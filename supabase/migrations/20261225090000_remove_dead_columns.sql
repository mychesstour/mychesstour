-- =============================================================================
-- Remove dead columns and enum values (#958, from the #861 review).
--
--   registrations.registered_by
--     Nothing has read it since #506: checkout_attempts.payer_user_id records
--     who paid (ADR 0032). Dropped with idx_registrations_registered_by and
--     its FK; start_checkout no longer writes it.
--
--   users.is_verified
--     It only ever meant "verified_at IS NOT NULL", with no CHECK tying the
--     two. Dropped; readers test verified_at. link_claimed_account (#968)
--     stops setting it, and anonymise_user_audit_logs drops it from the
--     users keep-list (old audit snapshots that still hold it lose that key,
--     like any other column outside the list).
--
--   registration_status 'forfeited'
--     Never written. Removed from the enum; chk_cancelled_fields_consistent
--     loses it, and start_checkout and prune_audit_logs stop testing for it.
--
--   guardianship_basis 'appointed', guardianship_authorisation_method
--   'document'
--     Never written: create_dependent refused 'appointed' (BASIS_NOT_SUPPORTED)
--     and nothing wrote 'document'. Both removed; create_dependent loses the
--     refusal. Adding a value back later is one ALTER TYPE ... ADD VALUE.
--
-- Postgres can't drop an enum value, so each enum is rebuilt: the old type is
-- renamed, the new one created with the same name, and the columns cast
-- across through text. A row still holding a removed value makes the cast
-- fail and the migration stop, so nothing is silently rewritten. What
-- depends on the old type is dropped first and recreated after: the CHECKs
-- with enum literals, uq_guardianships_one_active_helper, the
-- enforce_helper_guardian_exclusive trigger (it names authorisation_method),
-- the registrations.status default, and create_dependent /
-- minor_guardianship_aged_out, whose arguments use guardianship_basis.
-- Their definitions and grants are unchanged apart from the type.
-- =============================================================================

-- ---- registrations.registered_by -------------------------------------------

CREATE OR REPLACE FUNCTION public.start_checkout(p_payer_user_id uuid, p_tournament_id uuid, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c_max_items                constant integer := 10;
  v_item                     jsonb;
  v_user_id                  uuid;
  v_fee_tier                 varchar(50);
  v_amount_cents             integer;
  v_user_ids                 uuid[] := ARRAY[]::uuid[];
  v_max                      integer;
  v_commission_rate          numeric(5,2);
  v_organization_id          uuid;
  v_amounts                  record;
  v_reg                      registrations;
  v_superseded               uuid[];
  v_superseded_purchases     jsonb;
  v_attempt_id               uuid;
  v_registration_id          uuid;
  v_payment_id               uuid;
  v_total                    integer := 0;
  v_lines                    jsonb := '[]'::jsonb;
  v_taken                    integer;
BEGIN
  IF p_payer_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_CART: a payer is required' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > c_max_items THEN
    RAISE EXCEPTION 'INVALID_CART: between 1 and % participants are required', c_max_items
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_user_id      := (v_item ->> 'user_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;
    IF v_user_id IS NULL OR coalesce(v_fee_tier, '') = ''
       OR v_amount_cents IS NULL OR v_amount_cents < 0 THEN
      RAISE EXCEPTION 'INVALID_CART: every participant needs a user_id, a fee_tier and an amount_cents of 0 or more'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_user_id = ANY (v_user_ids) THEN
      RAISE EXCEPTION 'INVALID_CART: participant % is in the cart twice', v_user_id
        USING ERRCODE = 'P0001';
    END IF;
    v_user_ids := v_user_ids || v_user_id;
  END LOOP;

  SELECT max_participants, commission_rate, organization_id
  INTO v_max, v_commission_rate, v_organization_id
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF prize_pool_blocks_registration(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_POOL_NOT_FUNDED: registration opens once the prize pool is funded'
      USING ERRCODE = 'P0001';
  END IF;

  FOREACH v_user_id IN ARRAY v_user_ids LOOP
    PERFORM assert_participant_not_self_managed_minor(v_user_id);
    PERFORM assert_payer_acts_for(p_payer_user_id, v_user_id);
  END LOOP;

  SELECT array_agg(DISTINCT p.checkout_attempt_id) INTO v_superseded
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND r.user_id = ANY (v_user_ids)
    AND a.status = 'pending';

  IF v_superseded IS NOT NULL THEN
    PERFORM 1 FROM checkout_attempts
    WHERE id = ANY (v_superseded)
    ORDER BY id
    FOR UPDATE;
  END IF;

  FOR v_reg IN
    SELECT * FROM registrations
    WHERE tournament_id = p_tournament_id
      AND user_id = ANY (v_user_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_reg.status = 'confirmed' THEN
      RAISE EXCEPTION 'ALREADY_REGISTERED: participant % is already registered for this tournament', v_reg.user_id
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_superseded IS NOT NULL THEN
    WITH failed AS (
      UPDATE checkout_attempts
      SET status = 'failed'
      WHERE id = ANY (v_superseded)
        AND status = 'pending'
      RETURNING chip_purchase_id
    )
    SELECT coalesce(jsonb_agg(chip_purchase_id) FILTER (WHERE chip_purchase_id IS NOT NULL), '[]'::jsonb)
    INTO v_superseded_purchases
    FROM failed;

    UPDATE payments
    SET status = 'failed'
    WHERE checkout_attempt_id = ANY (v_superseded)
      AND status = 'pending';

    UPDATE registrations r
    SET status              = 'cancelled_payment',
        cancelled_at        = now(),
        cancellation_reason = 'checkout_superseded'
    FROM payments p
    WHERE p.id = r.current_payment_id
      AND p.checkout_attempt_id = ANY (v_superseded)
      AND r.status = 'pending_payment'
      AND (r.user_id IS NULL OR NOT (r.user_id = ANY (v_user_ids)));
  END IF;

  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament_id, p_payer_user_id, 0, now() + interval '10 minutes')
  RETURNING id INTO v_attempt_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_user_id      := (v_item ->> 'user_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;

    SELECT * INTO v_amounts
    FROM compute_registration_amounts(v_amount_cents, v_commission_rate);

    SELECT id INTO v_registration_id
    FROM registrations
    WHERE tournament_id = p_tournament_id
      AND user_id = v_user_id;

    IF v_registration_id IS NULL THEN
      INSERT INTO registrations (user_id, tournament_id, fee_tier, status)
      VALUES (v_user_id, p_tournament_id, v_fee_tier, 'pending_payment')
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET fee_tier            = v_fee_tier,
          status              = 'pending_payment',
          registered_at       = now(),
          cancelled_at        = NULL,
          cancellation_reason = NULL
      WHERE id = v_registration_id;
    END IF;

    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, fee_tier, currency, status,
      checkout_attempt_id
    ) VALUES (
      'registration', p_tournament_id, v_registration_id, p_payer_user_id, v_organization_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents,
      v_amounts.net_amount_cents, v_fee_tier, 'MYR', 'pending',
      v_attempt_id
    )
    RETURNING id INTO v_payment_id;

    UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;

    v_total := v_total + v_amounts.gross_amount_cents;
    v_lines := v_lines || jsonb_build_object(
      'user_id', v_user_id,
      'registration_id', v_registration_id,
      'payment_id', v_payment_id,
      'fee_tier', v_fee_tier,
      'gross_amount_cents', v_amounts.gross_amount_cents
    );
  END LOOP;

  v_taken := count_taken_seats(p_tournament_id);
  IF v_taken > v_max THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_taken, v_max
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE checkout_attempts SET total_gross_cents = v_total WHERE id = v_attempt_id;

  RETURN jsonb_build_object(
    'checkout_attempt_id', v_attempt_id,
    'total_gross_cents', v_total,
    'superseded_purchase_ids', coalesce(v_superseded_purchases, '[]'::jsonb),
    'items', v_lines
  );
END;
$function$;

ALTER TABLE registrations DROP COLUMN registered_by;

-- ---- users.is_verified ------------------------------------------------------

CREATE OR REPLACE FUNCTION public.link_claimed_account(p_auth_user_id uuid, p_email text, p_email_confirmed_at timestamp with time zone, p_token_hash text, p_terms_version character varying)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_claim account_claims;
  v_user  users;
  v_dob   date;
BEGIN
  SELECT * INTO v_claim FROM account_claims WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_claim.status <> 'pending' OR v_claim.expires_at <= now() THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this handover link is no longer valid'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_UNVERIFIED: the account''s email must be verified'
      USING ERRCODE = 'P0001';
  END IF;
  IF canonical_email(p_email) IS DISTINCT FROM canonical_email(v_claim.email) THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: the account must use the address the link was sent to'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM guardianships
    WHERE guardian_user_id = v_claim.guardian_user_id
      AND dependent_user_id = v_claim.dependent_user_id
      AND status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_INVALID: the guardian who started this handover no longer acts for this player'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_user FROM users WHERE id = v_claim.dependent_user_id FOR UPDATE;
  IF v_user.account_type <> 'managed' OR v_user.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this record can''t be handed over any more'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT date_of_birth INTO v_dob FROM player_profiles WHERE user_id = v_user.id;
  IF v_dob IS NULL
     OR v_dob > ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold their own account'
      USING ERRCODE = 'P0001';
  END IF;

  IF email_registered(p_email) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN: an account already uses this email'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE users
    SET auth_user_id      = p_auth_user_id,
        email             = p_email,
        account_type      = 'self',
        contact_email     = NULL,
        terms_version     = p_terms_version,
        terms_accepted_at = CASE WHEN p_terms_version IS NULL THEN NULL ELSE now() END,
        verified_at       = now()
    WHERE id = v_user.id;

  UPDATE guardianships
    SET status = 'claimed'
    WHERE dependent_user_id = v_user.id
      AND status = 'active';

  UPDATE account_claims
    SET status = 'accepted', accepted_at = now(), auth_user_id = p_auth_user_id
    WHERE id = v_claim.id;

  RETURN v_user.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.anonymise_user_audit_logs(p_user_id uuid)
 RETURNS TABLE(snapshots_anonymised integer, changed_by_cleared integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  c_keep_users           constant text[] := ARRAY[
    'id', 'verified_at', 'terms_version', 'terms_accepted_at',
    'created_at', 'updated_at', 'deleted_at'
  ];
  c_keep_player_profiles constant text[] := ARRAY['user_id', 'created_at', 'updated_at'];
  -- The account number is already masked to its last 4 on the way in; the
  -- holder's name and the bank are what is left to strip.
  c_keep_player_bank     constant text[] := ARRAY[
    'id', 'user_id', 'status', 'is_active', 'verified_at', 'created_at', 'updated_at'
  ];
  -- The address is what identifies the invitee; token_hash is already masked
  -- and goes too.
  c_keep_invitations     constant text[] := ARRAY[
    'id', 'organization_id', 'role_id', 'status', 'invited_by', 'created_at',
    'expires_at', 'responded_at', 'responded_by'
  ];
  c_financial            constant text[] := ARRAY[
    'payments', 'refunds', 'payouts', 'registrations', 'prize_awards', 'prize_fundings',
    'checkout_attempts'
  ];
  v_bank_rows            integer;
  v_invitation_rows      integer;
  v_emails               text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users row, or set deleted_at, before anonymising its audit history.';
  END IF;

  -- Every address the account has had, while the users snapshots still say.
  SELECT array_agg(DISTINCT lower(e.email)) INTO v_emails
  FROM (
    SELECT a.old_data ->> 'email' AS email
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT a.new_data ->> 'email'
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT u.email FROM users u WHERE u.id = p_user_id
  ) e
  WHERE e.email IS NOT NULL AND e.email <> '[anonymised]';

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM (VALUES ('users', c_keep_users), ('player_profiles', c_keep_player_profiles)) AS k(table_name, keep)
  WHERE a.table_name = k.table_name
    AND a.record_id  = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS snapshots_anonymised = ROW_COUNT;

  -- A player bank account's audit rows are keyed by the account's own id, so
  -- they are found by the owner recorded inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_bank),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_bank)
  WHERE a.table_name = 'player_bank_accounts'
    AND COALESCE(a.new_data, a.old_data) ->> 'user_id' = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_player_bank)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_player_bank));
  GET DIAGNOSTICS v_bank_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_bank_rows;

  -- Invitations addressed to the user, found by address (the email never
  -- changes on an invitation row, so either snapshot carries it).
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_invitations),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_invitations)
  WHERE a.table_name = 'organization_invitations'
    AND lower(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_emails)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_invitations)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_invitations));
  GET DIAGNOSTICS v_invitation_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_invitation_rows;

  UPDATE audit_logs
  SET changed_by = NULL
  WHERE changed_by = p_user_id
    AND table_name <> ALL (c_financial);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$function$;

ALTER TABLE users DROP COLUMN is_verified;

-- ---- registration_status without 'forfeited' -------------------------------

CREATE OR REPLACE FUNCTION public.prune_audit_logs(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 5000)
 RETURNS TABLE(audited_table text, eligible bigint, deleted bigint)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  c_never_pruned constant text[] := ARRAY[
    'payments', 'refunds', 'payouts', 'prize_awards', 'prize_fundings',
    'organization_bank_accounts', 'player_bank_accounts',
    'tournaments', 'tournament_cancellation_requests'
  ];
  v_policy  record;
  v_cutoff  timestamptz;
  v_budget  integer;
BEGIN
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'DRY_RUN_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'LIMIT_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  v_budget := p_limit;

  FOR v_policy IN SELECT * FROM audit_log_retention() ORDER BY 1 LOOP
    IF v_policy.audited_table = ANY (c_never_pruned) THEN
      RAISE EXCEPTION 'RETENTION_POLICY_COVERS_FINANCIAL_TABLE'
        USING ERRCODE = 'P0001', DETAIL = v_policy.audited_table;
    END IF;
    IF v_policy.scope NOT IN ('all', 'never_paid')
       OR (v_policy.scope = 'never_paid' AND v_policy.audited_table <> 'registrations') THEN
      RAISE EXCEPTION 'UNKNOWN_RETENTION_SCOPE'
        USING ERRCODE = 'P0001', DETAIL = v_policy.audited_table || ': ' || v_policy.scope;
    END IF;

    v_cutoff := now() - v_policy.keep_for;
    audited_table := v_policy.audited_table;
    deleted := 0;

    IF v_policy.scope = 'all' THEN
      SELECT count(*) INTO eligible
      FROM audit_logs a
      WHERE a.table_name = v_policy.audited_table
        AND a.created_at < v_cutoff;

      IF NOT p_dry_run AND v_budget > 0 AND eligible > 0 THEN
        DELETE FROM audit_logs d
        WHERE d.id IN (
          SELECT a.id
          FROM audit_logs a
          WHERE a.table_name = v_policy.audited_table
            AND a.table_name <> ALL (c_never_pruned)
            AND a.created_at < v_cutoff
          ORDER BY a.created_at
          LIMIT v_budget
        );
        GET DIAGNOSTICS deleted = ROW_COUNT;
      END IF;
    ELSE
      SELECT count(*) INTO eligible
      FROM audit_logs a
      JOIN registrations r ON r.id::text = a.record_id
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE a.table_name = 'registrations'
        AND a.created_at < v_cutoff
        AND COALESCE(t.registration_closed_at, t.registration_deadline) < v_cutoff
        AND r.status <> 'confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM payments p
          WHERE p.registration_id = r.id AND p.status = 'paid'
        );

      IF NOT p_dry_run AND v_budget > 0 AND eligible > 0 THEN
        DELETE FROM audit_logs d
        WHERE d.id IN (
          SELECT a.id
          FROM audit_logs a
          JOIN registrations r ON r.id::text = a.record_id
          JOIN tournaments t ON t.id = r.tournament_id
          WHERE a.table_name = 'registrations'
            AND a.table_name <> ALL (c_never_pruned)
            AND a.created_at < v_cutoff
            AND COALESCE(t.registration_closed_at, t.registration_deadline) < v_cutoff
            AND r.status <> 'confirmed'
            AND NOT EXISTS (
              SELECT 1 FROM payments p
              WHERE p.registration_id = r.id AND p.status = 'paid'
            )
          ORDER BY a.created_at
          LIMIT v_budget
          FOR UPDATE OF r SKIP LOCKED
        );
        GET DIAGNOSTICS deleted = ROW_COUNT;
      END IF;
    END IF;

    v_budget := v_budget - deleted;

    RETURN NEXT;
  END LOOP;
END;
$function$;

ALTER TYPE registration_status RENAME TO registration_status_old;
CREATE TYPE registration_status AS ENUM (
  'pending_payment', 'failed_payment', 'cancelled_payment', 'confirmed', 'withdrawn'
);

ALTER TABLE registrations DROP CONSTRAINT chk_cancelled_fields_consistent;
ALTER TABLE registrations ALTER COLUMN status DROP DEFAULT;
ALTER TABLE registrations
  ALTER COLUMN status TYPE registration_status USING status::text::registration_status;
ALTER TABLE registrations ALTER COLUMN status SET DEFAULT 'pending_payment';
ALTER TABLE registrations ADD CONSTRAINT chk_cancelled_fields_consistent
  CHECK ((status IN ('cancelled_payment', 'withdrawn')) = (cancelled_at IS NOT NULL));

DROP TYPE registration_status_old;

-- ---- guardianship_basis without 'appointed', authorisation method without
-- ---- 'document' --------------------------------------------------------------

DROP FUNCTION create_dependent(uuid, text, text, date, guardianship_relationship,
                               guardianship_basis, text, gender, text, text);
DROP FUNCTION minor_guardianship_aged_out(guardianship_basis, date);

ALTER TYPE guardianship_basis RENAME TO guardianship_basis_old;
CREATE TYPE guardianship_basis AS ENUM ('minor', 'authorised');
ALTER TYPE guardianship_authorisation_method RENAME TO guardianship_authorisation_method_old;
CREATE TYPE guardianship_authorisation_method AS ENUM ('player_invite', 'guardian_attestation');

ALTER TABLE guardianships
  DROP CONSTRAINT chk_guardianship_minor_relationship,
  DROP CONSTRAINT chk_guardianship_authorisation_for_basis;
DROP INDEX uq_guardianships_one_active_helper;
DROP TRIGGER enforce_helper_guardian_exclusive ON guardianships;

ALTER TABLE guardianships
  ALTER COLUMN basis TYPE guardianship_basis USING basis::text::guardianship_basis,
  ALTER COLUMN authorisation_method TYPE guardianship_authorisation_method
    USING authorisation_method::text::guardianship_authorisation_method;
ALTER TABLE sensitive_data_consents
  ALTER COLUMN on_behalf_basis TYPE guardianship_basis
    USING on_behalf_basis::text::guardianship_basis;

ALTER TABLE guardianships
  ADD CONSTRAINT chk_guardianship_minor_relationship
    CHECK (basis <> 'minor' OR relationship IN ('parent', 'legal_guardian')),
  ADD CONSTRAINT chk_guardianship_authorisation_for_basis
    CHECK ((basis = 'minor') = (authorisation_method IS NULL));
CREATE UNIQUE INDEX uq_guardianships_one_active_helper
  ON guardianships (dependent_user_id)
  WHERE status = 'active' AND authorisation_method = 'player_invite';
CREATE TRIGGER enforce_helper_guardian_exclusive
  BEFORE INSERT OR UPDATE OF status, guardian_user_id, dependent_user_id, authorisation_method
  ON guardianships
  FOR EACH ROW EXECUTE FUNCTION enforce_helper_guardian_exclusive();

DROP TYPE guardianship_basis_old;
DROP TYPE guardianship_authorisation_method_old;

CREATE FUNCTION public.minor_guardianship_aged_out(p_basis guardianship_basis, p_date_of_birth date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT p_basis = 'minor'
     AND p_date_of_birth IS NOT NULL
     AND p_date_of_birth <=
         ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date;
$function$;

CREATE FUNCTION public.create_dependent(p_guardian_user_id uuid, p_first_name text, p_last_name text, p_date_of_birth date, p_relationship guardianship_relationship, p_basis guardianship_basis, p_terms_version text, p_gender gender DEFAULT NULL::gender, p_nationality text DEFAULT NULL::text, p_contact_email text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today         date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_adult_cutoff  date := (v_today - interval '18 years')::date;
  v_first_name    text := btrim(p_first_name);
  v_last_name     text := btrim(p_last_name);
  v_nationality   text := NULLIF(btrim(p_nationality), '');
  v_contact_email text := NULLIF(lower(btrim(p_contact_email)), '');
  v_method        guardianship_authorisation_method;
  v_existing      record;
  v_dependent_id  uuid;
  v_guardianship  uuid;
BEGIN
  PERFORM 1
  FROM users
  WHERE id = p_guardian_user_id
    AND account_type = 'self'
    AND auth_user_id IS NOT NULL
    AND deleted_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GUARDIAN_NOT_ELIGIBLE: only a self-managed account can add dependents'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(v_first_name, '') = '' OR coalesce(v_last_name, '') = '' THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: first and last name are required'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_date_of_birth IS NULL OR p_date_of_birth > v_today THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: a date of birth on or before today is required'
      USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(btrim(p_terms_version), '') = '' THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: the guardian must accept the Terms'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_basis = 'minor' THEN
    IF p_date_of_birth <= v_adult_cutoff THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis minor needs a dependent under 18'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_contact_email IS NOT NULL THEN
      RAISE EXCEPTION 'INVALID_DEPENDENT: only an adult dependent may have a contact email'
        USING ERRCODE = 'P0001';
    END IF;
    v_method := NULL;
  ELSE
    IF p_date_of_birth > v_adult_cutoff THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis % needs a dependent aged 18 or over', p_basis
        USING ERRCODE = 'P0001';
    END IF;
    v_method := 'guardian_attestation';
  END IF;

  SELECT g.id AS guardianship_id, g.status, u.id AS dependent_id
  INTO v_existing
  FROM guardianships g
  JOIN users u ON u.id = g.dependent_user_id
  JOIN player_profiles p ON p.user_id = u.id
  WHERE g.guardian_user_id = p_guardian_user_id
    AND u.account_type = 'managed'
    AND u.deleted_at IS NULL
    AND lower(u.first_name) = lower(v_first_name)
    AND lower(u.last_name) = lower(v_last_name)
    AND p.date_of_birth = p_date_of_birth
    AND g.status IN ('active', 'revoked')
  ORDER BY (g.status = 'active') DESC, g.created_at
  LIMIT 1
  FOR UPDATE OF g;

  IF FOUND THEN
    IF v_existing.status = 'active' THEN
      RAISE EXCEPTION 'DEPENDENT_EXISTS: this dependent is already on your account'
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE guardianships
    SET status               = 'active',
        revoked_at           = NULL,
        relationship         = p_relationship,
        basis                = p_basis,
        authorisation_method = v_method,
        terms_version        = p_terms_version,
        terms_accepted_at    = now()
    WHERE id = v_existing.guardianship_id;

    UPDATE users
    SET contact_email = v_contact_email
    WHERE id = v_existing.dependent_id
      AND contact_email IS DISTINCT FROM v_contact_email;

    RETURN jsonb_build_object(
      'dependent_id', v_existing.dependent_id,
      'guardianship_id', v_existing.guardianship_id,
      'reactivated', true
    );
  END IF;

  INSERT INTO users (email, first_name, last_name, account_type, contact_email)
  VALUES (NULL, v_first_name, v_last_name, 'managed', v_contact_email)
  RETURNING id INTO v_dependent_id;

  INSERT INTO player_profiles (user_id, date_of_birth, gender, nationality)
  VALUES (v_dependent_id, p_date_of_birth, p_gender, v_nationality);

  INSERT INTO guardianships (
    guardian_user_id, dependent_user_id, relationship, basis,
    terms_version, terms_accepted_at, authorisation_method
  ) VALUES (
    p_guardian_user_id, v_dependent_id, p_relationship, p_basis,
    p_terms_version, now(), v_method
  )
  RETURNING id INTO v_guardianship;

  RETURN jsonb_build_object(
    'dependent_id', v_dependent_id,
    'guardianship_id', v_guardianship,
    'reactivated', false
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION minor_guardianship_aged_out(guardianship_basis, date) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION create_dependent(uuid, text, text, date, guardianship_relationship,
                                            guardianship_basis, text, gender, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION minor_guardianship_aged_out(guardianship_basis, date) TO service_role;
GRANT EXECUTE ON FUNCTION create_dependent(uuid, text, text, date, guardianship_relationship,
                                           guardianship_basis, text, gender, text, text)
  TO service_role;
