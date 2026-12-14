-- Function rules (#1002, from the third #861 review)
--
-- Error wrappers. update_updated_at_column, audit_trigger_func,
-- handle_new_user and handle_claimed_user_confirmed no longer catch WHEN OTHERS
-- and re-raise it as P0001. The handler cost a subtransaction on every audited
-- or updated row and hid the SQLSTATE: a deadlock (40P01), a serialization
-- failure (40001) or a unique violation (23505) now reaches the caller as
-- itself. Callers match on the code prefix in the message, which is unchanged.
--
-- Audit rows. audit_trigger_func scopes the rows of
-- tournament_cancellation_requests, tournament_reschedule_requests,
-- tournament_schedule_items and prize_returns to the tournament's
-- organization, tournament_reschedule_choices through its registration, and
-- organization_registered_names and organization_document_holds through their
-- organization_id, so the org-admin audit policy sees them. token_hash is
-- masked for helper_invitations and account_claims as it already was for
-- organization_invitations. anonymise_user_audit_logs keeps changed_by on
-- prize_returns rows, as on the other financial tables.
--
-- Actor ids are checked in the database. A server-only function that takes the
-- id of the user acting checks that user's permission itself, with the
-- permission its route checks: assert_platform_permission (platform.manage for
-- every admin function) and assert_org_permission (the organization's
-- permission). Both raise 42501 with a code prefix; the functions whose prefix
-- src already matches keep it (COMMISSION_FORBIDDEN, ADJUSTMENT_FORBIDDEN,
-- NOMINATION_FORBIDDEN, PAYOUT_FORBIDDEN, INVITATION_FORBIDDEN), the rest use
-- FORBIDDEN. A system caller (the payout sweep) passes no actor:
-- queue_payout checks p_requested_by only when it is given. This replaces "the
-- route checks, the function trusts its arguments" in the EXECUTE PRIVILEGES
-- blocks of 003 and 006: the revokes still keep clients out, and the function
-- no longer depends on its caller having checked.
-- set_organization_bank_account's actor is now required, and
-- remove_tournament_winner takes p_removed_by.
--
-- Review functions. Every review_* function refuses a NULL or unknown action
-- (22023), and a reject needs a reason. review_organization_application
-- reviews only a pending application (APPLICATION_NOT_PENDING); approving an
-- approved one returns already_reviewed: true and changes nothing.
--
-- Shared helpers:
--   malaysia_today()           today's date in Malaysia
--   eighteenth_birthday(dob)   the day a person turns 18, as isUnderAdultAge
--                              in src: a 29 February birth turns 18 on 1 March
--                              (dob + interval '18 years' gave 28 February, so
--                              the age-out notices and the revoke ran a day
--                              early)
--   results_final_on(end_date) the first day a tournament's winners can no
--                              longer be corrected (RESULTS_CORRECTION_DAYS)
--   assert_email_shaped(email) INVALID_EMAIL (22023) unless the address has
--                              the shape the funder-email CHECK uses
-- revoke_dependent decides which registrations are still upcoming from the
-- venue's date.
--
-- Left as they are:
--   pending_organization_invitations_for_user keeps returning
--   SETOF organization_invitations: PostgREST embeds the role, organization
--   and inviter only for a function returning a table's row type, and the
--   caller's select already names the columns, so token_hash never leaves the
--   database.
--   The permission parameter of has_global_permission(_for_user) stays
--   varchar(50): changing a parameter type means dropping the function, which
--   26 RLS policies use. A text argument is cast implicitly.
--
-- Comments in 003 that this corrects (they move at the next flatten):
--   the never_paid scope of the audit-log retention and
--   review_tournament_cancellation mention a 'forfeited' status, which doesn't
--   exist; the 003 EXECUTE PRIVILEGES block names is_org_approved, which
--   doesn't exist, and says create_organization_application calls
--   set_organization_bank_account, which stopped in #671; the beneficiary
--   guard describes a client PATCH that #951 revoked, so it is defence in depth;
--   guard_tournament_paid_fields says max_participants is NOT NULL (only a draft
--   may leave it NULL since #988, and a draft has no payments).
--   idx_organization_invitations_pending_canonical moves from 003 to 002.

-- =============================================
-- SHARED HELPERS
-- =============================================
CREATE FUNCTION malaysia_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
$$;

-- 18 years after a leap year is never a leap year, so a 29 February birth has
-- no 29 February eighteenth birthday: it is 1 March, as in isUnderAdultAge.
CREATE FUNCTION eighteenth_birthday(p_date_of_birth date)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN extract(month FROM p_date_of_birth) = 2 AND extract(day FROM p_date_of_birth) = 29
      THEN make_date(extract(year FROM p_date_of_birth)::integer + 18, 3, 1)
    ELSE (p_date_of_birth + interval '18 years')::date
  END;
$$;

-- Winners can be entered and corrected from the last day of the tournament
-- until 30 days after it (RESULTS_CORRECTION_DAYS in src/lib/tournaments/winners.ts).
CREATE FUNCTION results_final_on(p_end_date date)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_end_date + 31;
$$;

CREATE FUNCTION assert_email_shaped(p_email text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_email IS NULL OR p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'INVALID_EMAIL: a valid email address is required' USING ERRCODE = '22023';
  END IF;
END;
$$;

-- The acting user's permission, checked by the function that acts. p_code is
-- the prefix of the message, which src matches on.
CREATE FUNCTION assert_platform_permission(
  p_user_id    uuid,
  p_permission text,
  p_code       text DEFAULT 'FORBIDDEN'
)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR NOT has_global_permission_for_user(p_user_id, p_permission) THEN
    RAISE EXCEPTION '%: % is required', p_code, p_permission USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION assert_org_permission(
  p_user_id    uuid,
  p_org_id     uuid,
  p_permission text,
  p_code       text DEFAULT 'FORBIDDEN'
)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR p_org_id IS NULL
     OR NOT has_org_permission_for_user(p_user_id, p_org_id, p_permission) THEN
    RAISE EXCEPTION '%: % is required', p_code, p_permission USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_platform_permission(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION assert_platform_permission(uuid, text, text) TO service_role;
REVOKE EXECUTE ON FUNCTION assert_org_permission(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION assert_org_permission(uuid, uuid, text, text) TO service_role;

-- =============================================
-- ERROR WRAPPERS DROPPED
-- =============================================

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = public;

CREATE OR REPLACE FUNCTION handle_claimed_user_confirmed()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.users WHERE id = NEW.id) THEN
    RETURN NEW;
  END IF;

  PERFORM link_claimed_account(
    NEW.id, NEW.email, NEW.email_confirmed_at,
    NEW.raw_user_meta_data->>'claim_token_hash',
    NULLIF(NEW.raw_user_meta_data->>'terms_version', '')
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  v_terms_version varchar(20) := NULLIF(NEW.raw_user_meta_data->>'terms_version', '');
  v_date_of_birth date        := NULLIF(NEW.raw_user_meta_data->>'date_of_birth', '')::date;
  v_claim_hash    text        := NULLIF(NEW.raw_user_meta_data->>'claim_token_hash', '');
  v_locale        app_locale  := CASE
    WHEN NEW.raw_user_meta_data->>'locale' IN ('en', 'ms')
      THEN (NEW.raw_user_meta_data->>'locale')::app_locale
  END;
  v_claim_email   text;
BEGIN
  IF v_claim_hash IS NOT NULL THEN
    SELECT email INTO v_claim_email
      FROM account_claims
      WHERE token_hash = v_claim_hash
        AND status = 'pending'
        AND expires_at > now();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CLAIM_INVALID: this handover link is no longer valid'
        USING ERRCODE = 'P0001';
    END IF;
    IF canonical_email(NEW.email) IS DISTINCT FROM canonical_email(v_claim_email) THEN
      RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: the account must use the address the link was sent to'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.email_confirmed_at IS NOT NULL THEN
      PERFORM link_claimed_account(NEW.id, NEW.email, NEW.email_confirmed_at,
                                   v_claim_hash, v_terms_version);
      IF v_locale IS NOT NULL THEN
        UPDATE public.users SET locale = v_locale WHERE id = NEW.id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF eighteenth_birthday(v_date_of_birth) > malaysia_today() THEN
    RAISE EXCEPTION 'UNDER_18: an account holder must be 18 or over; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.users (
    id, email, terms_version, terms_accepted_at, locale
  )
  VALUES (
    NEW.id,
    NEW.email,
    v_terms_version,
    CASE WHEN v_terms_version IS NULL THEN NULL ELSE now() END,
    COALESCE(v_locale, 'en')
  );

  INSERT INTO public.player_profiles (user_id, first_name, last_name, date_of_birth)
  VALUES (
    NEW.id,
    btrim(COALESCE(NEW.raw_user_meta_data->>'first_name', '')),
    btrim(COALESCE(NEW.raw_user_meta_data->>'last_name', '')),
    v_date_of_birth
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- =============================================
-- AUDIT ROWS
-- =============================================

-- What gets redacted in each audited table's snapshot, decided here and
-- nowhere else. A new sensitive column belongs here in the PR that adds it.
--   organization_bank_accounts.account_number, player_bank_accounts.account_number:
--     masked to the last 4 digits.
--   player_profiles.oku_document_path, organization_documents.storage_path:
--     capability-bearing; anyone holding one can be issued a signed URL to a
--     private-bucket document. Filename rule: only the extension survives.
--   organization_documents.original_filename: whatever the uploader called the
--     file, which for an identity document is often the IC number or full name.
--     Filename rule.
--   organization_invitations, helper_invitations, account_claims: token_hash,
--     the hash of a link that grants something.
CREATE OR REPLACE FUNCTION redact_audit_snapshot(p_table_name text, p_data jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_table_name
    WHEN 'player_profiles' THEN
      redact_jsonb_filenames(p_data, ARRAY['oku_document_path'])
    WHEN 'organization_bank_accounts' THEN
      redact_jsonb_columns(p_data, ARRAY['account_number'])
    WHEN 'player_bank_accounts' THEN
      redact_jsonb_columns(p_data, ARRAY['account_number'])
    WHEN 'organization_documents' THEN
      redact_jsonb_filenames(p_data, ARRAY['storage_path', 'original_filename'])
    WHEN 'organization_invitations' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    WHEN 'helper_invitations' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    WHEN 'account_claims' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    ELSE p_data
  END;
$$;

CREATE OR REPLACE FUNCTION audit_trigger_func()
RETURNS TRIGGER AS $$
DECLARE
  v_record_id  text;
  v_org_id     uuid;
  v_old        jsonb;
  v_new        jsonb;
  v_changed_by uuid;
  v_pk_col     text := COALESCE(TG_ARGV[0], 'id');
  v_claims     jsonb := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_headers    jsonb;
  v_actor      text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := row_to_json(OLD)::jsonb;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := row_to_json(NEW)::jsonb;
  END IF;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'registrations'
     AND (v_old - 'current_payment_id') = (v_new - 'current_payment_id') THEN
    RETURN NEW;
  END IF;

  v_record_id := COALESCE(v_new, v_old) ->> v_pk_col;

  v_old := redact_audit_snapshot(TG_TABLE_NAME, v_old);
  v_new := redact_audit_snapshot(TG_TABLE_NAME, v_new);

  IF TG_TABLE_NAME = 'organizations' THEN
    v_org_id := v_record_id::uuid;
  ELSIF TG_TABLE_NAME IN (
    'organization_memberships', 'tournaments', 'payments', 'payouts',
    'organization_bank_accounts', 'organization_documents', 'prize_awards',
    'organization_invitations', 'organization_registered_names',
    'organization_document_holds'
  ) THEN
    v_org_id := (COALESCE(v_new, v_old) ->> 'organization_id')::uuid;
  ELSIF TG_TABLE_NAME IN (
    'registrations', 'prize_fundings', 'checkout_attempts', 'tournament_winners',
    'tournament_cancellation_requests', 'tournament_reschedule_requests',
    'tournament_schedule_items', 'prize_returns'
  ) THEN
    SELECT t.organization_id INTO v_org_id
    FROM tournaments t
    WHERE t.id = (COALESCE(v_new, v_old) ->> 'tournament_id')::uuid;
  ELSIF TG_TABLE_NAME IN ('refunds', 'tournament_reschedule_choices') THEN
    SELECT t.organization_id INTO v_org_id
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = (COALESCE(v_new, v_old) ->> 'registration_id')::uuid;
  END IF;

  IF v_claims ->> 'role' = 'service_role' THEN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  END IF;

  SELECT u.id INTO v_changed_by
  FROM public.users u
  WHERE u.id = NULLIF(v_claims ->> 'sub', '')::uuid;

  IF v_changed_by IS NULL THEN
    v_actor := COALESCE(
      NULLIF(current_setting('app.audit_actor', true), ''),
      v_headers ->> 'x-audit-actor'
    );
    IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT u.id INTO v_changed_by FROM public.users u WHERE u.id = v_actor::uuid;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (table_name, record_id, action, changed_by, organization_id, context, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    v_record_id,
    TG_OP::audit_action,
    v_changed_by,
    v_org_id,
    left(COALESCE(
      NULLIF(current_setting('app.audit_context', true), ''),
      NULLIF(v_headers ->> 'x-audit-context', ''),
      'trigger'
    ), 100),
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION anonymise_user_audit_logs(p_user_id uuid)
 RETURNS TABLE(snapshots_anonymised integer, changed_by_cleared integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  c_keep_users           constant text[] := ARRAY[
    'id', 'verified_at', 'terms_version', 'terms_accepted_at',
    'created_at', 'updated_at', 'deleted_at'
  ];
  c_keep_player_profiles constant text[] := ARRAY['id', 'user_id', 'created_at', 'updated_at'];
  -- The account number is already masked to its last 4 on the way in; the
  -- holder's name and the bank are what is left to strip.
  c_keep_player_bank     constant text[] := ARRAY[
    'id', 'player_id', 'status', 'is_active', 'verified_at', 'created_at', 'updated_at'
  ];
  -- The address is what identifies the invitee; token_hash is already masked
  -- and goes too.
  c_keep_invitations     constant text[] := ARRAY[
    'id', 'organization_id', 'role_id', 'role_scope', 'status', 'invited_by', 'created_at',
    'last_sent_at', 'expires_at', 'responded_at', 'responded_by'
  ];
  -- Guardianship tables (#965): ids, states and times survive. What goes is the
  -- address (a claim's is the player's, a helper invitation's the helper's),
  -- the token hash, and what the link says about the person: relationship,
  -- basis and authorisation method. A guardianship keeps the Terms version and
  -- time, the evidence of who accepted the Terms for a minor, as users does.
  c_keep_guardianships   constant text[] := ARRAY[
    'id', 'guardian_user_id', 'dependent_player_id', 'status', 'terms_version',
    'terms_accepted_at', 'created_at', 'revoked_at'
  ];
  c_keep_account_claims  constant text[] := ARRAY[
    'id', 'dependent_player_id', 'guardian_user_id', 'status', 'created_at',
    'expires_at', 'accepted_at', 'cancelled_at'
  ];
  c_keep_helper_invites  constant text[] := ARRAY[
    'id', 'player_user_id', 'status', 'created_at', 'last_sent_at', 'expires_at',
    'responded_at', 'responded_by', 'guardianship_id'
  ];
  c_financial            constant text[] := ARRAY[
    'payments', 'refunds', 'payouts', 'registrations', 'prize_awards', 'prize_fundings',
    'checkout_attempts', 'prize_returns'
  ];
  v_bank_rows            integer;
  v_invitation_rows      integer;
  v_guardianship_rows    integer;
  v_emails               text[];
  v_mailboxes            text[];
  v_players              text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  -- p_user_id is a deleted account, or a deleted player with no account (a
  -- dependent): the ids never collide, so one argument serves both.
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM player_profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users or player_profiles row, or set deleted_at, before anonymising its audit history.';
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

  -- The player rows the account held, found through the snapshots: the row
  -- itself is gone with the account (player_profiles.user_id cascades). For a
  -- dependent, the player is p_user_id itself.
  SELECT COALESCE(array_agg(DISTINCT a.record_id), '{}') INTO v_players
  FROM audit_logs a
  WHERE a.table_name = 'player_profiles'
    AND (   a.record_id = p_user_id::text
         OR p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id'));

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_users),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_users)
  WHERE a.table_name = 'users'
    AND a.record_id  = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_users)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_users));
  GET DIAGNOSTICS snapshots_anonymised = ROW_COUNT;

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_profiles),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_profiles)
  WHERE a.table_name = 'player_profiles'
    AND a.record_id  = ANY (v_players)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_player_profiles)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_player_profiles));
  GET DIAGNOSTICS v_bank_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_bank_rows;

  -- A player bank account's audit rows are keyed by the account's own id, so
  -- they are found by the owner recorded inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_bank),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_bank)
  WHERE a.table_name = 'player_bank_accounts'
    AND COALESCE(a.new_data, a.old_data) ->> 'player_id' = ANY (v_players)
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

  -- Guardianships and account claims they were either side of, found by the
  -- ids inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM (VALUES ('guardianships', c_keep_guardianships),
               ('account_claims', c_keep_account_claims)) AS k(table_name, keep)
  WHERE a.table_name = k.table_name
    AND (   COALESCE(a.new_data, a.old_data) ->> 'guardian_user_id' = p_user_id::text
         OR COALESCE(a.new_data, a.old_data) ->> 'dependent_player_id' = ANY (v_players))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS v_guardianship_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_guardianship_rows;

  -- Helper invitations they sent, or that reached their mailbox at any address
  -- the account has had.
  SELECT array_agg(DISTINCT canonical_email(e)) INTO v_mailboxes FROM unnest(v_emails) AS e;
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_helper_invites),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_helper_invites)
  WHERE a.table_name = 'helper_invitations'
    AND (   COALESCE(a.new_data, a.old_data) ->> 'player_user_id' = p_user_id::text
         OR canonical_email(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_mailboxes))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_helper_invites)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_helper_invites));
  GET DIAGNOSTICS v_guardianship_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_guardianship_rows;

  UPDATE audit_logs
  SET changed_by = NULL
  WHERE changed_by = p_user_id
    AND table_name <> ALL (c_financial);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$function$;

-- =============================================
-- ADMIN FUNCTIONS: platform.manage, checked here
-- =============================================

CREATE OR REPLACE FUNCTION review_organization_application(
  p_org_id            uuid,
  p_reviewer_id       uuid,
  p_action            text,
  p_rejection_reason  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org           organizations;
  v_owner_role_id integer;
  v_new_status    approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');

  -- Lock the organization row so concurrent reviews serialize.
  SELECT * INTO v_org
    FROM organizations
    WHERE id = p_org_id AND deleted_at IS NULL
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization % not found', p_org_id USING ERRCODE = 'P0002';
  END IF;

  -- Its payout account was released when it was rejected, and the applicant
  -- may be part-way through amending it.
  IF p_action = 'approve' AND v_org.approval_status = 'rejected' THEN
    RAISE EXCEPTION 'APPLICATION_REJECTED: a rejected application cannot be approved; the applicant must amend and resubmit it'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' AND v_org.approval_status = 'approved' THEN
    RETURN jsonb_build_object(
      'id', v_org.id,
      'name', v_org.name,
      'approval_status', v_org.approval_status,
      'reviewed_at', v_org.reviewed_at,
      'already_reviewed', true
    );
  END IF;

  -- Rejecting an approved organization isn't a review: ending a partnership is
  -- end_organization_partnership.
  IF v_org.approval_status <> 'pending' THEN
    RAISE EXCEPTION 'APPLICATION_NOT_PENDING: only a pending application can be reviewed'
      USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  BEGIN
    UPDATE organizations
      SET approval_status  = v_new_status,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = CASE WHEN p_action = 'reject' THEN btrim(p_rejection_reason) END
      WHERE id = p_org_id;
  EXCEPTION
    WHEN unique_violation THEN
      -- idx_organizations_name_active: another organization with this name
      -- was approved first.
      RAISE EXCEPTION 'NAME_TAKEN: an approved organization already uses this name'
        USING ERRCODE = 'P0001';
  END;

  IF p_action = 'approve' THEN
    SELECT id INTO v_owner_role_id
      FROM roles
      WHERE name = 'owner' AND scope = 'organization';

    IF v_owner_role_id IS NULL THEN
      RAISE EXCEPTION 'owner role not found';
    END IF;

    INSERT INTO organization_memberships (organization_id, user_id, role_id)
      VALUES (p_org_id, v_org.created_by, v_owner_role_id)
      ON CONFLICT (organization_id, user_id) DO NOTHING;
  ELSE
    -- Frees the destination while the application is out of review
    -- (uniq_active_bank_destination). Never registered with CHIP Send: that
    -- only happens on approval. A resubmission registers it again.
    UPDATE organization_bank_accounts
      SET is_active = false
      WHERE organization_id = p_org_id AND is_active;
  END IF;

  INSERT INTO organization_application_events (organization_id, event, reason, actor_id, created_at)
    VALUES (
      p_org_id,
      v_new_status::text::org_application_event,
      CASE WHEN p_action = 'reject' THEN btrim(p_rejection_reason) END,
      p_reviewer_id,
      v_reviewed_at
    );

  RETURN jsonb_build_object(
    'id', v_org.id,
    'name', v_org.name,
    'approval_status', v_new_status,
    'reviewed_at', v_reviewed_at,
    'already_reviewed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION review_tournament_cancellation(
  p_request_id        uuid,
  p_reviewer_id       uuid,
  p_action            text,
  p_rejection_reason  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request      tournament_cancellation_requests;
  v_new_status   approval_status;
  v_reviewed_at  timestamptz := now();
  v_paid_out     bigint;
  v_refunds_due  bigint;
  v_held         bigint;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');

  -- Lock the request row so concurrent reviews serialize.
  SELECT * INTO v_request
    FROM tournament_cancellation_requests
    WHERE id = p_request_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cancellation request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'cancellation request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  -- Money already sent to the organizer makes the refunds unfundable: every
  -- confirmed player gets their full GROSS back from the Collect balance, but the
  -- organizer's NET has left through CHIP Send, and there is no automated
  -- claw-back. So approval is refused, with the shortfall, until ops have
  -- recovered it: record_payout_adjustment books what the organizer paid back,
  -- and the platform holds that again (#991). A payout still being sent
  -- may complete at any moment, so it blocks too. Locking the tournament
  -- serializes this with queue_payout, request_early_payout and
  -- claim_payout_send, which marks a payout 'processing' before CHIP is called.
  IF p_action = 'approve' THEN
    PERFORM 1 FROM tournaments WHERE id = v_request.tournament_id FOR UPDATE;

    SELECT COALESCE(SUM(p.gross_amount_cents), 0) INTO v_paid_out
      FROM payments p
      WHERE p.tournament_id = v_request.tournament_id
        AND p.type = 'organizer_payout'
        AND p.status = 'paid';

    IF v_paid_out > 0 THEN
      -- Shortfall = refunds this approval would queue - what the platform still
      -- holds for the tournament (gross collected, net of refunds and payouts,
      -- plus what the organizer paid back).
      SELECT COALESCE(SUM(p.gross_amount_cents), 0) INTO v_refunds_due
        FROM registrations r
        JOIN payments p ON p.id = r.current_payment_id
        WHERE r.tournament_id = v_request.tournament_id
          AND r.status = 'confirmed'
          AND p.type = 'registration'
          AND p.status = 'paid';
      SELECT COALESCE(SUM(s.net_collected_cents + s.total_adjustment_cents), 0) - v_paid_out
        INTO v_held
        FROM tournament_payout_summary s
        WHERE s.tournament_id = v_request.tournament_id;

      IF v_refunds_due > v_held THEN
        RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: % cents paid out, % cents short of the refunds',
          v_paid_out, v_refunds_due - v_held
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM payouts po
      WHERE po.tournament_id = v_request.tournament_id AND po.status = 'processing'
    ) THEN
      RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_new_status := CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  UPDATE tournament_cancellation_requests
    SET status           = v_new_status,
        reviewed_by      = p_reviewer_id,
        reviewed_at      = v_reviewed_at,
        rejection_reason = CASE WHEN p_action = 'reject' THEN btrim(p_rejection_reason) END
    WHERE id = p_request_id;

  IF p_action = 'approve' THEN
    UPDATE tournaments
      SET status = 'cancelled'
      WHERE id = v_request.tournament_id;

    -- Queue a full refund for every confirmed (paid) player. The amount is the
    -- gross the player actually paid, sourced from their current (paid)
    -- registration payment. Registrations in any other status never paid, so
    -- they're excluded.
    -- ON CONFLICT makes this idempotent against uniq_refund_per_registration:
    -- a refund already exists → leave it untouched.
    INSERT INTO refunds (
      registration_id, refund_amount_cents, reason, requested_by, requested_at
    )
    SELECT r.id, p.gross_amount_cents, 'tournament_cancelled', p_reviewer_id, v_reviewed_at
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.tournament_id = v_request.tournament_id
      AND r.status = 'confirmed'
      AND p.type = 'registration'
      AND p.status = 'paid'
    ON CONFLICT (registration_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', v_new_status,
    'reviewed_at', v_reviewed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION review_tournament_reschedule(
  p_request_id        uuid,
  p_reviewer_id       uuid,
  p_action            text,
  p_rejection_reason  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request      tournament_reschedule_requests;
  v_tournament   tournaments;
  v_now          timestamptz := now();
  v_shift        integer;
  v_new_deadline timestamptz;
  v_choice_until timestamptz;
  v_choices      integer := 0;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');

  SELECT * INTO v_request
    FROM tournament_reschedule_requests
    WHERE id = p_request_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reschedule request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'reschedule request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'reject' THEN
    IF p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '' THEN
      RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
    END IF;

    UPDATE tournament_reschedule_requests
      SET status = 'rejected',
          reviewed_by = p_reviewer_id,
          reviewed_at = v_now,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'id', v_request.id,
      'tournament_id', v_request.tournament_id,
      'status', 'rejected',
      'reviewed_at', v_now
    );
  END IF;

  SELECT * INTO v_tournament
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;

  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF (v_tournament.start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.start_date <> v_request.old_start_date
     OR v_tournament.end_date <> v_request.old_end_date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: dates_changed' USING ERRCODE = 'P0001';
  END IF;
  IF (v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_not_future' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.new_start_date > (v_request.old_start_date + interval '6 months')::date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_too_late' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = v_tournament.id
      AND p.type = 'organizer_payout'
      AND p.status = 'paid'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout has been sent' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payouts po
    WHERE po.tournament_id = v_tournament.id AND po.status = 'processing'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout is being sent' USING ERRCODE = 'P0001';
  END IF;

  v_shift := v_request.new_start_date - v_request.old_start_date;
  v_new_deadline := v_tournament.registration_deadline + make_interval(days => v_shift);
  IF v_tournament.published_at IS NOT NULL AND v_new_deadline < v_tournament.published_at THEN
    v_new_deadline := v_tournament.published_at;
  END IF;
  IF v_new_deadline > v_request.new_start_date::timestamptz THEN
    v_new_deadline := v_request.new_start_date::timestamptz;
  END IF;

  PERFORM set_config('app.reschedule_tournament_id', v_tournament.id::text, true);

  UPDATE tournaments
    SET start_date = v_request.new_start_date,
        end_date = v_request.new_end_date,
        registration_deadline = v_new_deadline,
        registration_closed_at = CASE
          WHEN registration_closed_at IS NULL THEN NULL
          WHEN registration_closed_at >= registration_deadline THEN v_new_deadline
          ELSE LEAST(registration_closed_at, v_new_deadline)
        END,
        entry_fees = shift_entry_fee_validity(entry_fees, v_shift)
    WHERE id = v_tournament.id;

  PERFORM set_config('app.reschedule_tournament_id', '', true);

  v_choice_until := LEAST(
    v_now + interval '7 days',
    v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone
  );

  UPDATE tournament_reschedule_requests
    SET status = 'approved',
        reviewed_by = p_reviewer_id,
        reviewed_at = v_now,
        rejection_reason = NULL,
        choice_deadline = v_choice_until
    WHERE id = p_request_id;

  INSERT INTO tournament_reschedule_choices (request_id, registration_id)
  SELECT p_request_id, r.id
  FROM registrations r
  JOIN payments p ON p.id = r.current_payment_id
  WHERE r.tournament_id = v_tournament.id
    AND r.status = 'confirmed'
    AND p.type = 'registration'
    AND p.status = 'paid';
  GET DIAGNOSTICS v_choices = ROW_COUNT;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', 'approved',
    'reviewed_at', v_now,
    'choice_deadline', v_choice_until,
    'old_start_date', v_request.old_start_date,
    'old_end_date', v_request.old_end_date,
    'new_start_date', v_request.new_start_date,
    'new_end_date', v_request.new_end_date,
    'choices_opened', v_choices
  );
END;
$$;

CREATE OR REPLACE FUNCTION review_bank_account_name(
  p_bank_account_id uuid,
  p_reviewer_id     uuid,
  p_action          text,
  p_note            text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner      text;
  v_org_id     uuid;
  v_player_id    uuid;
  v_status     bank_account_status;
  v_is_active  boolean;
  v_note       text := NULLIF(btrim(p_note), '');
  v_new_status bank_account_status;
BEGIN
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');
  IF p_action IS NULL OR p_action NOT IN ('confirm', 'reject') THEN
    RAISE EXCEPTION 'action must be confirm or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'NOTE_REQUIRED: say why the account is confirmed or rejected'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT 'organization', organization_id, NULL::uuid, status, is_active
    INTO v_owner, v_org_id, v_player_id, v_status, v_is_active
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND THEN
    SELECT 'player', NULL::uuid, player_id, status, is_active
      INTO v_owner, v_org_id, v_player_id, v_status, v_is_active
      FROM player_bank_accounts
      WHERE id = p_bank_account_id
      FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  IF v_status <> 'name_mismatch' THEN
    RAISE EXCEPTION 'NOT_UNDER_REVIEW: this account is %, not awaiting a name review', v_status
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_is_active THEN
    RAISE EXCEPTION 'SUPERSEDED: the owner has replaced this account since'
      USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE p_action WHEN 'confirm' THEN 'verified' ELSE 'rejected' END::bank_account_status;

  IF v_owner = 'organization' THEN
    UPDATE organization_bank_accounts
      SET status           = v_new_status,
          verified_at      = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
          name_reviewed_by = p_reviewer_id,
          name_reviewed_at = now(),
          name_review_note = v_note
      WHERE id = p_bank_account_id;
  ELSE
    UPDATE player_bank_accounts
      SET status           = v_new_status,
          verified_at      = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
          name_reviewed_by = p_reviewer_id,
          name_reviewed_at = now(),
          name_review_note = v_note
      WHERE id = p_bank_account_id;
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'owner',             v_owner,
    'organization_id',   v_org_id,
    'player_id',         v_player_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         v_is_active
  );
END;
$$;

CREATE OR REPLACE FUNCTION review_payout_request(
  p_payout_id        uuid,
  p_reviewer_id      uuid,
  p_action           text,
  p_rejection_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_payout        payouts;
  v_problem       text;
  v_cap           integer;
  v_bank_id       uuid;
  v_new_approval  approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM payouts WHERE id = p_payout_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout % not found', p_payout_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  -- Automatic payouts are created approved, so they land here too.
  IF v_payout.approval <> 'pending' THEN
    RAISE EXCEPTION 'PAYOUT_ALREADY_REVIEWED: payout % already reviewed', p_payout_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    v_problem := early_payout_problem(v_payout.tournament_id, p_payout_id);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
    END IF;

    SELECT c.cap_cents INTO v_cap FROM early_payout_cap(v_payout.tournament_id, p_payout_id) c;
    IF v_payout.amount_cents > v_cap THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',
        v_payout.amount_cents, v_cap
        USING ERRCODE = 'P0001';
    END IF;

    -- early_payout_problem guarantees there is one.
    SELECT b.id INTO v_bank_id
      FROM organization_bank_accounts b
      WHERE b.organization_id = v_payout.recipient_organization_id AND b.is_active AND b.status = 'verified';

    v_new_approval := 'approved';
    UPDATE payouts
      SET approval        = v_new_approval,
          reviewed_by     = p_reviewer_id,
          reviewed_at     = v_reviewed_at,
          bank_account_id = v_bank_id
      WHERE id = p_payout_id;
  ELSE
    v_new_approval := 'rejected';
    UPDATE payouts
      SET approval         = v_new_approval,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_payout_id;

    UPDATE payouts SET superseded_by = NULL WHERE superseded_by = p_payout_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_payout.id,
    'tournament_id',   v_payout.tournament_id,
    'organization_id', v_payout.organization_id,
    'amount_cents',    v_payout.amount_cents,
    'approval',        v_new_approval,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION review_prize_award(
  p_award_id         uuid,
  p_reviewer_id      uuid,
  p_action           text,
  p_rejection_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_tournament    tournaments;
  v_award         prize_awards;
  v_position      record;
  v_available     integer;
  v_new_approval  approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_WITHDRAWN: the organizer withdrew prize award %', p_award_id
      USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_ALREADY_REVIEWED: prize award % already reviewed', p_award_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    IF v_tournament.status = 'cancelled' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
    ) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
    END IF;
    IF now() >= prize_claim_deadline(v_tournament_id) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
    END IF;
    IF v_award.player_id IS NULL THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_missing' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_position FROM prize_pool_position(v_tournament_id);
    IF v_position.distribution <> 'platform' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_position.fully_funded THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: pool_not_funded' USING ERRCODE = 'P0001';
    END IF;

    v_available := available_prize_pool_cents(v_tournament_id, p_award_id);
    IF v_award.amount_cents > v_available THEN
      RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_POOL: % cents requested, % cents of the collected pool is uncommitted',
        v_award.amount_cents, v_available
        USING ERRCODE = 'P0001';
    END IF;

    v_new_approval := 'approved';
    UPDATE prize_awards
      SET approval    = v_new_approval,
          reviewed_by = p_reviewer_id,
          reviewed_at = v_reviewed_at
      WHERE id = p_award_id;
  ELSE
    v_new_approval := 'rejected';
    UPDATE prize_awards
      SET approval         = v_new_approval,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'player_id',       v_award.player_id,
    'amount_cents',    v_award.amount_cents,
    'approval',        v_new_approval,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION close_chargeback(p_chargeback_id uuid, p_admin_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cb chargebacks;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage');
  PERFORM 1 FROM tournaments
  WHERE id = (SELECT tournament_id FROM chargebacks WHERE id = p_chargeback_id) FOR UPDATE;
  SELECT * INTO v_cb FROM chargebacks WHERE id = p_chargeback_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_cb.status <> 'open' THEN
    RETURN 'not_open';
  END IF;
  UPDATE chargebacks
  SET status = 'lost', resolved_at = now(), resolved_by = p_admin_id
  WHERE id = p_chargeback_id;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_manual_prize_return(p_return_id uuid, p_admin_id uuid, p_reference text, p_min_age interval)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_return     prize_returns;
  v_payment_id uuid;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage');
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'PRIZE_RETURN_REFERENCE_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize return % not found', p_return_id USING ERRCODE = 'P0002';
  END IF;

  IF v_return.processed_at IS NOT NULL OR v_return.chip_refund_id IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_RETURN_NOT_RECORDABLE: settled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT refund_fire_due(v_return.last_fired_at, p_min_age) THEN
    RAISE EXCEPTION 'PRIZE_RETURN_NOT_RECORDABLE: in_flight' USING ERRCODE = 'P0001';
  END IF;

  v_payment_id := book_prize_return(v_return.tournament_id, v_return.amount_cents, 'manual');
  UPDATE prize_returns
    SET payment_id       = v_payment_id,
        processed_at     = now(),
        recorded_by      = p_admin_id,
        manual_reference = btrim(p_reference)
    WHERE id = p_return_id;

  RETURN jsonb_build_object(
    'return_id', v_return.id,
    'tournament_id', v_return.tournament_id,
    'already_processed', false,
    'newly_settled', true,
    'newly_failed', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.schedule_commission_change(p_rate numeric, p_effective_at timestamp with time zone, p_admin_id uuid)
 RETURNS commission_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pending   commission_rates;
  v_current   numeric;
  v_effective timestamptz;
  v_row       commission_rates;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage', 'COMMISSION_FORBIDDEN');
  IF p_rate IS NULL OR p_rate < 0 OR p_rate > 100 OR p_rate <> round(p_rate, 2) THEN
    RAISE EXCEPTION 'INVALID_COMMISSION_RATE: the rate must be between 0 and 100 with at most 2 decimal places, got %', p_rate
      USING ERRCODE = '22023';
  END IF;
  LOCK TABLE commission_rates IN SHARE ROW EXCLUSIVE MODE;
  SELECT * INTO v_pending
  FROM commission_rates
  WHERE cancelled_at IS NULL
    AND effective_at > now()
  ORDER BY effective_at
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_PENDING: a change to % takes effect at %; cancel it first',
      v_pending.rate, v_pending.effective_at
      USING ERRCODE = 'P0001';
  END IF;
  v_effective := GREATEST(COALESCE(p_effective_at, now()), now());
  v_current   := commission_rate_at(now());
  IF p_rate = v_current THEN
    RAISE EXCEPTION 'COMMISSION_RATE_UNCHANGED: the commission is already %', v_current
      USING ERRCODE = 'P0001';
  END IF;
  IF p_rate > v_current AND v_effective < now() + interval '28 days' THEN
    RAISE EXCEPTION 'COMMISSION_INCREASE_TOO_SOON: an increase from % to % can take effect no earlier than %',
      v_current, p_rate, now() + interval '28 days'
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO commission_rates (rate, effective_at, created_by)
  VALUES (p_rate, v_effective, p_admin_id)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_commission_change(p_change_id uuid, p_admin_id uuid)
 RETURNS commission_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row commission_rates;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage', 'COMMISSION_FORBIDDEN');
  SELECT * INTO v_row FROM commission_rates WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission change % not found', p_change_id USING ERRCODE = 'P0002';
  END IF;
  IF v_row.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_ALREADY_CANCELLED: the change to % was cancelled at %',
      v_row.rate, v_row.cancelled_at
      USING ERRCODE = 'P0001';
  END IF;
  IF v_row.effective_at <= now() THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_IN_EFFECT: the change to % took effect at %; schedule a new change instead',
      v_row.rate, v_row.effective_at
      USING ERRCODE = 'P0001';
  END IF;
  UPDATE commission_rates
  SET cancelled_at = now(),
      cancelled_by = p_admin_id
  WHERE id = p_change_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;

CREATE OR REPLACE FUNCTION record_payout_adjustment(
  p_tournament_id uuid,
  p_amount_cents  integer,
  p_reference     text,
  p_admin_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org     uuid;
  v_payment uuid;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage', 'ADJUSTMENT_FORBIDDEN');
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'ADJUSTMENT_AMOUNT_INVALID: the amount must be positive, got %', p_amount_cents
      USING ERRCODE = '22023';
  END IF;
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'ADJUSTMENT_REFERENCE_REQUIRED: give the bank or transfer reference'
      USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO v_org FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('app.audit_actor', p_admin_id::text, true);
  PERFORM set_config('app.audit_context', 'record_payout_adjustment', true);

  INSERT INTO payments (
    type, tournament_id, organization_id,
    gross_amount_cents, platform_fee_cents, net_amount_cents,
    payment_method, status, paid_at, manual_reference
  ) VALUES (
    'adjustment', p_tournament_id, v_org,
    p_amount_cents, 0, p_amount_cents,
    'manual', 'paid', now(), btrim(p_reference)
  )
  RETURNING id INTO v_payment;

  PERFORM set_config('app.audit_actor', '', true);
  PERFORM set_config('app.audit_context', '', true);

  RETURN jsonb_build_object(
    'payment_id',    v_payment,
    'tournament_id', p_tournament_id,
    'amount_cents',  p_amount_cents
  );
END;
$$;

CREATE OR REPLACE FUNCTION queue_payout(p_tournament_id uuid, p_kind payout_kind, p_amount_cents integer, p_requested_by uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_blocked    text;
  v_recipient  uuid;
  v_problem    text;
  v_bank_id    uuid;
  v_available  integer;
  v_amount     integer;
  v_id         uuid;
BEGIN
  -- The payout sweep queues with no actor; an admin's request names the admin.
  IF p_requested_by IS NOT NULL THEN
    PERFORM assert_platform_permission(p_requested_by, 'platform.manage');
  END IF;
  IF p_kind <> 'automatic' THEN
    RAISE EXCEPTION 'PAYOUT_KIND_UNSUPPORTED: only automatic payouts are queued here'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  v_blocked := tournament_payout_block_reason(p_tournament_id);
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: %', v_blocked USING ERRCODE = 'P0001';
  END IF;

  -- Checked before the amount: with an automatic payout in progress, "already
  -- queued" is the true answer, not "below the minimum". A paid one doesn't stop
  -- another: what is left is a top-up.
  IF EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.kind = 'automatic'
      AND p.status IN ('pending', 'processing')
  ) THEN
    RETURN NULL;
  END IF;

  v_recipient := CASE
    WHEN v_tournament.beneficiary_accepted_at IS NOT NULL
      THEN v_tournament.beneficiary_organization_id
    ELSE v_tournament.organization_id
  END;

  v_available := available_payout_cents(p_tournament_id);

  IF p_amount_cents > v_available THEN
    RAISE EXCEPTION 'PAYOUT_EXCEEDS_AVAILABLE: % cents requested, % cents is available',
      p_amount_cents, v_available
      USING ERRCODE = 'P0001';
  END IF;

  v_amount := COALESCE(p_amount_cents, v_available);

  IF v_amount < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents is payable, the minimum is %',
      v_amount, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;

  v_problem := payout_recipient_problem(v_recipient);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_RECIPIENT_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
  END IF;

  SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_recipient AND b.is_active AND b.status = 'verified';

  INSERT INTO payouts (
    tournament_id, organization_id, recipient_organization_id, bank_account_id,
    kind, amount_cents, approval, requested_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, v_recipient, v_bank_id,
    'automatic', v_amount, 'approved', p_requested_by
  )
  ON CONFLICT (tournament_id) WHERE (kind = 'automatic' AND status IN ('pending', 'processing')) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE payouts
    SET superseded_by = v_id
    WHERE tournament_id = p_tournament_id
      AND kind = 'automatic'
      AND status = 'failed'
      AND superseded_by IS NULL;

  RETURN v_id;
END;
$function$;

-- =============================================
-- ORGANIZATION FUNCTIONS: the route's permission, checked here
-- =============================================

CREATE OR REPLACE FUNCTION public.request_early_payout(p_tournament_id uuid, p_user_id uuid, p_amount_cents integer, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_problem    text;
  v_cap        integer;
  v_seq        smallint;
  v_bank_id    uuid;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: the amount must be a positive number of cents'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: a reason is required' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.organization_id, 'payout.request', 'PAYOUT_FORBIDDEN');
  v_problem := early_payout_problem(p_tournament_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
  END IF;
  SELECT c.cap_cents INTO v_cap FROM early_payout_cap(p_tournament_id) c;
  IF p_amount_cents > v_cap THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',
      p_amount_cents, v_cap
      USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents requested, the minimum is %',
      p_amount_cents, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;
  -- early_payout_problem has already refused when both slots are held.
  SELECT s INTO v_seq
    FROM generate_series(1, 2) s
    WHERE NOT EXISTS (
      SELECT 1 FROM payouts p
      WHERE p.tournament_id = p_tournament_id
        AND p.kind = 'early'
        AND p.approval <> 'rejected'
        AND p.status <> 'failed'
        AND p.request_seq = s
    )
    ORDER BY s
    LIMIT 1;
  SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_tournament.organization_id AND b.is_active AND b.status = 'verified';
  INSERT INTO payouts (
    tournament_id, organization_id, recipient_organization_id, bank_account_id,
    kind, request_seq, amount_cents, approval, reason, requested_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, v_tournament.organization_id, v_bank_id,
    'early', v_seq, p_amount_cents, 'pending', btrim(p_reason), p_user_id
  )
  RETURNING id INTO v_id;
  -- This request is the retry of a failed one in the same slot, if there is one.
  UPDATE payouts
    SET superseded_by = v_id
    WHERE tournament_id = p_tournament_id
      AND kind = 'early'
      AND request_seq = v_seq
      AND status = 'failed'
      AND superseded_by IS NULL;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.nominate_payout_beneficiary(p_tournament_id uuid, p_beneficiary_org_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tournament tournaments;
  v_problem    text;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.organization_id, 'payout.request', 'NOMINATION_FORBIDDEN');
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'NOMINATION_CLOSED: this tournament is cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF p_beneficiary_org_id IS NOT NULL THEN
    IF p_beneficiary_org_id = v_tournament.organization_id THEN
      RAISE EXCEPTION 'NOMINATION_SELF: an organization cannot nominate itself' USING ERRCODE = 'P0001';
    END IF;
    v_problem := payout_recipient_problem(p_beneficiary_org_id);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'NOMINEE_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
    END IF;
  END IF;
  UPDATE tournaments
    SET beneficiary_organization_id = p_beneficiary_org_id,
        beneficiary_accepted_at     = NULL
    WHERE id = p_tournament_id;
  RETURN jsonb_build_object(
    'tournament_id',               p_tournament_id,
    'beneficiary_organization_id', p_beneficiary_org_id,
    'beneficiary_accepted_at',     NULL
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.accept_payout_nomination(p_tournament_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tournament tournaments;
  v_problem    text;
  v_accepted   timestamptz := now();
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_tournament.beneficiary_organization_id IS NULL THEN
    RAISE EXCEPTION 'NOMINATION_NOT_FOUND: this tournament has no pending nomination' USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.beneficiary_organization_id, 'payout.request', 'NOMINATION_FORBIDDEN');
  -- Idempotent: a double-click or a retried request is not an error.
  IF v_tournament.beneficiary_accepted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'tournament_id',               p_tournament_id,
      'beneficiary_organization_id', v_tournament.beneficiary_organization_id,
      'beneficiary_accepted_at',     v_tournament.beneficiary_accepted_at,
      'already_accepted',            true
    );
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'NOMINATION_CLOSED: this tournament is cancelled' USING ERRCODE = 'P0001';
  END IF;
  -- Re-checked: the nominee may have lapsed since it was nominated.
  v_problem := payout_recipient_problem(v_tournament.beneficiary_organization_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'NOMINEE_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
  END IF;
  UPDATE tournaments SET beneficiary_accepted_at = v_accepted WHERE id = p_tournament_id;
  RETURN jsonb_build_object(
    'tournament_id',               p_tournament_id,
    'beneficiary_organization_id', v_tournament.beneficiary_organization_id,
    'beneficiary_accepted_at',     v_accepted,
    'already_accepted',            false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.decline_payout_nomination(p_tournament_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tournament tournaments;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_tournament.beneficiary_organization_id IS NULL THEN
    RAISE EXCEPTION 'NOMINATION_NOT_FOUND: this tournament has no pending nomination' USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.beneficiary_organization_id, 'payout.request', 'NOMINATION_FORBIDDEN');
  IF v_tournament.beneficiary_accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'NOMINATION_ACCEPTED: an accepted nomination can only be withdrawn by the organizer'
      USING ERRCODE = 'P0001';
  END IF;
  UPDATE tournaments
    SET beneficiary_organization_id = NULL,
        beneficiary_accepted_at     = NULL
    WHERE id = p_tournament_id;
  RETURN jsonb_build_object(
    'tournament_id',            p_tournament_id,
    'declined_organization_id', v_tournament.beneficiary_organization_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION create_organization_invitation(p_org_id uuid, p_email text, p_role text, p_invited_by uuid, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_email   text := lower(btrim(p_email));
  v_role_id integer;
  v_id      uuid;
  v_created timestamptz;
  v_last_sent timestamptz;
  v_expires timestamptz;
  v_resent  boolean;
BEGIN
  PERFORM assert_org_permission(p_invited_by, p_org_id, 'org.invite', 'INVITATION_FORBIDDEN');
  IF NOT EXISTS (
    SELECT 1 FROM organizations
     WHERE id = p_org_id AND approval_status = 'approved' AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ORG_UNAVAILABLE: organization % is not approved', p_org_id
      USING ERRCODE = 'P0001';
  END IF;
  -- Owner is never offered by invitation.
  SELECT id INTO v_role_id FROM roles
   WHERE name = p_role AND scope = 'organization' AND name IN ('admin', 'member');
  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'INVITATION_INVALID_ROLE: % cannot be offered by invitation', p_role
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM organization_memberships m
      JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = p_org_id
       AND u.email_canonical = canonical_email(v_email)
       AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_MEMBER: % is already a member', v_email
      USING ERRCODE = '23505';
  END IF;
  INSERT INTO organization_invitations AS i
    (organization_id, email, role_id, token_hash, invited_by, expires_at)
  VALUES
    (p_org_id, v_email, v_role_id, p_token_hash, p_invited_by, now() + interval '30 days')
  ON CONFLICT (organization_id, email) WHERE status = 'pending'
  DO UPDATE SET
    role_id    = EXCLUDED.role_id,
    token_hash = EXCLUDED.token_hash,
    invited_by = EXCLUDED.invited_by,
    last_sent_at = now(),
    expires_at   = EXCLUDED.expires_at
  -- xmax is non-zero on the row an ON CONFLICT update rewrote, zero on a fresh insert.
  RETURNING i.id, i.created_at, i.last_sent_at, i.expires_at, (i.xmax <> 0)
    INTO v_id, v_created, v_last_sent, v_expires, v_resent;
  RETURN jsonb_build_object(
    'id',         v_id,
    'email',      v_email,
    'role',       p_role,
    'created_at',   v_created,
    'last_sent_at', v_last_sent,
    'expires_at', v_expires,
    'resent',     v_resent
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_organization_invitation(p_invitation_id uuid, p_org_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_inv organization_invitations;
BEGIN
  SELECT * INTO v_inv FROM organization_invitations
   WHERE id = p_invitation_id AND organization_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: invitation % not found', p_invitation_id
      USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, p_org_id, 'org.invite', 'INVITATION_FORBIDDEN');
  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status USING ERRCODE = 'P0001';
  END IF;
  UPDATE organization_invitations
     SET status = 'revoked', responded_at = now(), responded_by = p_user_id
   WHERE id = v_inv.id;
  RETURN jsonb_build_object('id', v_inv.id, 'email', v_inv.email);
END;
$function$;

DROP FUNCTION set_organization_bank_account(uuid, varchar, varchar, varchar, varchar, uuid);

CREATE OR REPLACE FUNCTION set_organization_bank_account(
  p_org_id         uuid,
  p_bank_code      varchar(11),
  p_bank_name      varchar(100),
  p_account_holder varchar(255),
  p_account_number varchar(50),
  p_actor_id       uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current organization_bank_accounts;
  v_row     organization_bank_accounts;
  v_changed boolean := true;
BEGIN
  -- Lock the organization so concurrent saves serialize; without it two
  -- requests could both deactivate and both insert.
  PERFORM 1 FROM organizations
    WHERE id = p_org_id AND deleted_at IS NULL
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization % not found', p_org_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_actor_id, p_org_id, 'bank_account.manage');

  SELECT * INTO v_current
    FROM organization_bank_accounts
    WHERE organization_id = p_org_id AND is_active;

  IF FOUND
     AND v_current.bank_code      = p_bank_code
     AND v_current.bank_name      = p_bank_name
     AND v_current.account_holder = p_account_holder
     AND v_current.account_number = p_account_number
     AND v_current.status <> 'rejected'
  THEN
    v_changed := false;
    v_row     := v_current;
  ELSE
    UPDATE organization_bank_accounts
      SET is_active = false
      WHERE organization_id = p_org_id AND is_active;

    INSERT INTO organization_bank_accounts (
      organization_id, bank_name, bank_code, account_holder, account_number, created_by
    ) VALUES (
      p_org_id, p_bank_name, p_bank_code, p_account_holder, p_account_number, p_actor_id
    )
    RETURNING * INTO v_row;
  END IF;

  -- Masked, like every other surface that touches this value. The full account
  -- number does not leave the table.
  RETURN jsonb_build_object(
    'changed',              v_changed,
    'id',                   v_row.id,
    'bank_name',            v_row.bank_name,
    'bank_code',            v_row.bank_code,
    'account_holder',       v_row.account_holder,
    'account_number_last4', right(v_row.account_number, 4),
    'status',               v_row.status,
    'rejection_reason',     v_row.rejection_reason,
    'verified_at',          v_row.verified_at
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION set_organization_bank_account(uuid, varchar, varchar, varchar, varchar, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION set_organization_bank_account(uuid, varchar, varchar, varchar, varchar, uuid) TO service_role;

CREATE OR REPLACE FUNCTION record_tournament_winner(
  p_tournament_id uuid,
  p_category      text,
  p_place         text,
  p_player_id     uuid,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_today      date;
  v_id         uuid;
BEGIN
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_entered_by, v_tournament.organization_id, 'tournament.edit');

  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;

  v_today := (now() AT TIME ZONE v_tournament.timezone)::date;
  IF v_today < v_tournament.end_date THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF v_today >= results_final_on(v_tournament.end_date) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  IF NOT is_declared_prize(v_tournament.prizes, v_category, v_place) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') = 'platform'
     AND COALESCE(declared_prize_amount_cents(v_tournament.prizes, v_category, v_place), 0) > 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: prize_paid_by_platform' USING ERRCODE = 'P0001';
  END IF;

  IF p_player_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.player_id = p_player_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO tournament_winners (tournament_id, category, place, player_id, entered_by)
  VALUES (p_tournament_id, v_category, v_place, p_player_id, p_entered_by)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

DROP FUNCTION remove_tournament_winner(uuid, uuid);

CREATE OR REPLACE FUNCTION remove_tournament_winner(
  p_tournament_id uuid,
  p_winner_id     uuid,
  p_removed_by    uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_removed_by, v_tournament.organization_id, 'tournament.edit');
  IF NOT EXISTS (
    SELECT 1 FROM tournament_winners w
    WHERE w.id = p_winner_id AND w.tournament_id = p_tournament_id
  ) THEN
    RAISE EXCEPTION 'tournament winner % not found', p_winner_id USING ERRCODE = 'P0002';
  END IF;

  IF (now() AT TIME ZONE v_tournament.timezone)::date >= results_final_on(v_tournament.end_date) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM tournament_winners WHERE id = p_winner_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION remove_tournament_winner(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION remove_tournament_winner(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION enter_prize_award(
  p_tournament_id uuid,
  p_player_id     uuid,
  p_category      text,
  p_place         text,
  p_amount_cents  integer,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_declared   integer;
  v_committed  integer;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'amount_cents must be positive' USING ERRCODE = '22023';
  END IF;
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_entered_by, v_tournament.organization_id, 'payout.request');

  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') <> 'platform' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;
  -- The final round is played on end_date, so results exist from that day on.
  IF (v_tournament.end_date::timestamp AT TIME ZONE v_tournament.timezone) > now() THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF now() >= prize_claim_deadline(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
  END IF;
  IF p_player_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.player_id = p_player_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  v_declared := declared_prize_amount_cents(v_tournament.prizes, v_category, v_place);
  IF v_declared IS NULL OR v_declared <= 0 THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.amount_cents), 0) INTO v_committed
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
      AND a.category = v_category
      AND a.place IS NOT DISTINCT FROM v_place
      AND a.approval <> 'rejected'
      AND a.status <> 'failed';

  IF v_committed + p_amount_cents > v_declared THEN
    RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_PRIZE: % cents requested, % cents of this prize is left',
      p_amount_cents, v_declared - v_committed
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO prize_awards (
    tournament_id, organization_id, player_id, category, place, amount_cents, entered_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, p_player_id, v_category, v_place,
    p_amount_cents, p_entered_by
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION withdraw_prize_award(
  p_tournament_id uuid,
  p_award_id      uuid,
  p_withdrawn_by  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org          uuid;
  v_award        prize_awards;
  v_withdrawn_at timestamptz := now();
BEGIN
  SELECT organization_id INTO v_org FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_withdrawn_by, v_org, 'payout.request');

  SELECT * INTO v_award FROM prize_awards
    WHERE id = p_award_id AND tournament_id = p_tournament_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_WITHDRAWABLE: withdrawn' USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_WITHDRAWABLE: %', v_award.approval USING ERRCODE = 'P0001';
  END IF;

  UPDATE prize_awards
    SET approval     = 'rejected',
        withdrawn_by = p_withdrawn_by,
        withdrawn_at = v_withdrawn_at
    WHERE id = p_award_id;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'player_id',       v_award.player_id,
    'category',        v_award.category,
    'place',           v_award.place,
    'amount_cents',    v_award.amount_cents,
    'withdrawn_at',    v_withdrawn_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION tournaments_awaiting_winners(p_organization_id uuid)
RETURNS TABLE (
  tournament_id   uuid,
  organization_id uuid,
  name            text,
  end_date        date,
  venue_today     date,
  distribution    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id,
         t.organization_id,
         t.name::text,
         t.end_date,
         (now() AT TIME ZONE t.timezone)::date,
         COALESCE(t.prizes->>'distribution', 'organizer')
    FROM tournaments t
   WHERE t.status = 'published'
     AND (p_organization_id IS NULL OR t.organization_id = p_organization_id)
     AND (now() AT TIME ZONE t.timezone)::date >= t.end_date
     AND (now() AT TIME ZONE t.timezone)::date < results_final_on(t.end_date)
     AND declares_prizes(t.prizes)
     AND NOT EXISTS (
       SELECT 1 FROM tournament_cancellation_requests c
        WHERE c.tournament_id = t.id AND c.status = 'pending'
     )
     AND EXISTS (
       SELECT 1 FROM registrations r
        WHERE r.tournament_id = t.id AND r.status = 'confirmed'
     )
     AND NOT EXISTS (SELECT 1 FROM tournament_winners w WHERE w.tournament_id = t.id)
     AND NOT EXISTS (
       SELECT 1 FROM prize_awards a
        WHERE a.tournament_id = t.id AND a.approval <> 'rejected' AND a.status <> 'failed'
     )
   ORDER BY t.end_date, t.name;
$$;

-- =============================================
-- EIGHTEEN, COMPUTED ONCE
-- =============================================

CREATE OR REPLACE FUNCTION public.create_dependent(p_guardian_user_id uuid, p_first_name text, p_last_name text, p_date_of_birth date, p_relationship guardianship_relationship, p_basis guardianship_basis, p_terms_version text, p_gender gender DEFAULT NULL::gender, p_nationality text DEFAULT NULL::text, p_contact_email text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today         date := malaysia_today();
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
    AND deleted_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GUARDIAN_NOT_ELIGIBLE: only a live account can add dependents'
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
    IF eighteenth_birthday(p_date_of_birth) <= v_today THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis minor needs a dependent under 18'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_contact_email IS NOT NULL THEN
      RAISE EXCEPTION 'INVALID_DEPENDENT: only an adult dependent may have a contact email'
        USING ERRCODE = 'P0001';
    END IF;
    v_method := NULL;
  ELSE
    IF eighteenth_birthday(p_date_of_birth) > v_today THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis % needs a dependent aged 18 or over', p_basis
        USING ERRCODE = 'P0001';
    END IF;
    v_method := 'guardian_attestation';
  END IF;

  SELECT g.id AS guardianship_id, g.status, p.id AS dependent_id
  INTO v_existing
  FROM guardianships g
  JOIN player_profiles p ON p.id = g.dependent_player_id
  WHERE g.guardian_user_id = p_guardian_user_id
    AND p.user_id IS NULL
    AND lower(p.first_name) = lower(v_first_name)
    AND lower(p.last_name) = lower(v_last_name)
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

    UPDATE player_profiles
    SET contact_email = v_contact_email
    WHERE id = v_existing.dependent_id
      AND contact_email IS DISTINCT FROM v_contact_email;

    RETURN jsonb_build_object(
      'dependent_id', v_existing.dependent_id,
      'guardianship_id', v_existing.guardianship_id,
      'reactivated', true
    );
  END IF;

  INSERT INTO player_profiles (
    first_name, last_name, contact_email, date_of_birth, gender, nationality
  )
  VALUES (
    v_first_name, v_last_name, v_contact_email, p_date_of_birth, p_gender, v_nationality
  )
  RETURNING id INTO v_dependent_id;

  INSERT INTO guardianships (
    guardian_user_id, dependent_player_id, relationship, basis,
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

CREATE OR REPLACE FUNCTION create_account_claim(
  p_guardian_user_id  uuid,
  p_dependent_player_id uuid,
  p_email             text,
  p_token_hash        text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_email   text := lower(btrim(p_email));
  v_player  player_profiles;
  v_claim   account_claims;
BEGIN
  PERFORM 1 FROM account_claims
    WHERE dependent_player_id = p_dependent_player_id
      AND status = 'pending'
    FOR UPDATE;

  PERFORM 1 FROM guardianships
    WHERE guardian_user_id = p_guardian_user_id
      AND dependent_player_id = p_dependent_player_id
      AND status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEPENDENT_NOT_FOUND: no active dependent with that id on this account'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM player_profiles WHERE id = p_dependent_player_id FOR UPDATE;
  IF v_player.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: only a dependent with no login of their own can be handed over'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_player.date_of_birth IS NULL
     OR eighteenth_birthday(v_player.date_of_birth) > malaysia_today() THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold their own account'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM assert_email_shaped(v_email);

  IF email_registered(v_email) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN: an account already uses this email'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE account_claims
    SET status = 'cancelled', cancelled_at = now()
    WHERE dependent_player_id = p_dependent_player_id
      AND status = 'pending';

  INSERT INTO account_claims (dependent_player_id, guardian_user_id, email, token_hash, expires_at)
    VALUES (p_dependent_player_id, p_guardian_user_id, v_email, p_token_hash, now() + interval '72 hours')
    RETURNING * INTO v_claim;

  RETURN jsonb_build_object(
    'claim_id',   v_claim.id,
    'email',      v_claim.email,
    'expires_at', v_claim.expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.link_claimed_account(p_auth_user_id uuid, p_email text, p_email_confirmed_at timestamp with time zone, p_token_hash text, p_terms_version character varying)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_claim  account_claims;
  v_player player_profiles;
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
      AND dependent_player_id = v_claim.dependent_player_id
      AND status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_INVALID: the guardian who started this handover no longer acts for this player'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM player_profiles WHERE id = v_claim.dependent_player_id FOR UPDATE;
  IF NOT FOUND OR v_player.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this record can''t be handed over any more'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_player.date_of_birth IS NULL
     OR eighteenth_birthday(v_player.date_of_birth) > malaysia_today() THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold their own account'
      USING ERRCODE = 'P0001';
  END IF;

  IF email_registered(p_email) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN: an account already uses this email'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO users (id, email, terms_version, terms_accepted_at, verified_at)
  VALUES (
    p_auth_user_id,
    p_email,
    p_terms_version,
    CASE WHEN p_terms_version IS NULL THEN NULL ELSE now() END,
    now()
  );

  UPDATE player_profiles
    SET user_id       = p_auth_user_id,
        contact_email = NULL
    WHERE id = v_player.id;

  UPDATE guardianships
    SET status = 'claimed'
    WHERE dependent_player_id = v_player.id
      AND status = 'active';

  UPDATE account_claims
    SET status = 'accepted', accepted_at = now(), auth_user_id = p_auth_user_id
    WHERE id = v_claim.id;

  RETURN p_auth_user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.minor_guardianship_aged_out(p_basis guardianship_basis, p_date_of_birth date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT p_basis = 'minor'
     AND p_date_of_birth IS NOT NULL
     AND eighteenth_birthday(p_date_of_birth) <= malaysia_today();
$function$;

CREATE OR REPLACE FUNCTION self_managed_minor(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM player_profiles p
    WHERE p.id = p_player_id
      AND p.user_id IS NOT NULL
      AND eighteenth_birthday(p.date_of_birth) > malaysia_today()
  );
$$;

CREATE OR REPLACE FUNCTION claim_guardianship_age_out_notices(
  p_notice_days integer,
  p_grace_days  integer
)
RETURNS TABLE (
  stage             guardianship_age_out_stage,
  guardianship_id   uuid,
  guardian_user_id  uuid,
  dependent_player_id uuid,
  turns_18_on       date,
  access_ends_on    date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := malaysia_today();
BEGIN
  IF p_notice_days IS NULL OR p_notice_days < 0 OR p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'notice and grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT g.id,
           g.guardian_user_id,
           g.dependent_player_id,
           eighteenth_birthday(p.date_of_birth) AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.id = g.dependent_player_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND eighteenth_birthday(p.date_of_birth) <= v_today + p_notice_days
  ),
  staged AS (
    SELECT d.*,
           CASE WHEN d.turns_18_on <= v_today THEN 'turned_18'
                ELSE 'upcoming' END::guardianship_age_out_stage AS stage
      FROM due d
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT s.id, s.stage FROM staged s
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id,
              guardianship_age_out_notices.stage
  )
  SELECT r.stage, s.id, s.guardian_user_id, s.dependent_player_id, s.turns_18_on,
         s.turns_18_on + p_grace_days
    FROM recorded r
    JOIN staged s ON s.id = r.guardianship_id AND s.stage = r.stage;
END;
$$;

CREATE OR REPLACE FUNCTION end_aged_out_minor_guardianships(p_grace_days integer)
RETURNS TABLE (
  guardianship_id   uuid,
  guardian_user_id  uuid,
  dependent_player_id uuid,
  turns_18_on       date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := malaysia_today();
  v_row   record;
BEGIN
  IF p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  FOR v_row IN
    SELECT g.id, g.guardian_user_id, g.dependent_player_id,
           eighteenth_birthday(p.date_of_birth) AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.id = g.dependent_player_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND eighteenth_birthday(p.date_of_birth) + p_grace_days <= v_today
     ORDER BY g.id
  LOOP
    PERFORM 1 FROM account_claims c
      WHERE c.dependent_player_id = v_row.dependent_player_id
        AND c.status = 'pending'
        AND c.expires_at > now()
      FOR UPDATE;
    CONTINUE WHEN FOUND;

    UPDATE guardianships g
       SET status = 'revoked', revoked_at = now()
     WHERE g.id = v_row.id AND g.status = 'active';
    CONTINUE WHEN NOT FOUND;

    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
      VALUES (v_row.id, 'ended')
      ON CONFLICT DO NOTHING;

    guardianship_id   := v_row.id;
    guardian_user_id  := v_row.guardian_user_id;
    dependent_player_id := v_row.dependent_player_id;
    turns_18_on       := v_row.turns_18_on;
    RETURN NEXT;
  END LOOP;

  RETURN QUERY
  WITH retry AS (
    SELECT g.id, g.guardian_user_id, g.dependent_player_id,
           eighteenth_birthday(p.date_of_birth) AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.id = g.dependent_player_id
     WHERE g.status = 'revoked'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND eighteenth_birthday(p.date_of_birth) + p_grace_days <= v_today
       AND (g.revoked_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date
           >= eighteenth_birthday(p.date_of_birth) + p_grace_days
       AND NOT EXISTS (
         SELECT 1 FROM guardianship_age_out_notices n
          WHERE n.guardianship_id = g.id AND n.stage = 'ended'
       )
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT r.id, 'ended' FROM retry r
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id
  )
  SELECT r.id, r.guardian_user_id, r.dependent_player_id, r.turns_18_on
    FROM recorded rec
    JOIN retry r ON r.id = rec.guardianship_id;
END;
$$;

-- =============================================
-- EMAIL SHAPE, VENUE DATE
-- =============================================

CREATE OR REPLACE FUNCTION create_helper_invitation(p_player_user_id uuid, p_email text, p_relationship guardianship_relationship, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_email      text := lower(btrim(p_email));
  v_expires_at timestamptz := now() + interval '72 hours';
  v_player     users;
  v_player_id  uuid;
  v_id         uuid;
BEGIN
  SELECT * INTO v_player
  FROM users
  WHERE id = p_player_user_id
  FOR NO KEY UPDATE;

  SELECT id INTO v_player_id FROM player_profiles WHERE user_id = p_player_user_id;

  IF v_player.id IS NULL
     OR v_player_id IS NULL
     OR v_player.deleted_at IS NOT NULL
     OR self_managed_minor(v_player_id) THEN
    RAISE EXCEPTION 'HELPER_INVITE_NOT_ALLOWED: only a self-managed account aged 18 or over can invite a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE guardian_user_id = p_player_user_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'HELPER_HAS_DEPENDENTS: a player who acts for others can''t appoint a helper'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM assert_email_shaped(v_email);
  IF p_relationship = 'legal_guardian' THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: a helper can''t be invited as a legal guardian'
      USING ERRCODE = 'P0001';
  END IF;

  IF canonical_email(v_email) = canonical_email(v_player.email) THEN
    RAISE EXCEPTION 'HELPER_SELF: you can''t invite yourself as your own helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships g
    JOIN users h ON h.id = g.guardian_user_id
    WHERE g.dependent_player_id = v_player_id
      AND g.status = 'active'
      AND h.deleted_at IS NULL
      AND h.email_canonical = canonical_email(v_email)
  ) THEN
    RAISE EXCEPTION 'HELPER_ALREADY_ACTIVE: this person already helps you'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_player_id = v_player_id
      AND status = 'active'
      AND authorisation_method = 'player_invite'
  ) THEN
    RAISE EXCEPTION 'PLAYER_HAS_HELPER: a player can have only one helper at a time'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE helper_invitations
  SET token_hash   = p_token_hash,
      relationship = p_relationship,
      last_sent_at = now(),
      expires_at   = v_expires_at
  WHERE player_user_id = p_player_user_id
    AND email = v_email
    AND status = 'pending'
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    INSERT INTO helper_invitations (
      player_user_id, email, relationship, token_hash, expires_at
    ) VALUES (
      p_player_user_id, v_email, p_relationship, p_token_hash, v_expires_at
    )
    RETURNING id INTO v_id;
  END IF;

  RETURN jsonb_build_object(
    'invitation_id', v_id,
    'email', v_email,
    'expires_at', v_expires_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION revoke_dependent(
  p_guardian_user_id  uuid,
  p_dependent_player_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_guardianship uuid;
  v_upcoming     jsonb;
BEGIN
  SELECT id INTO v_guardianship
  FROM guardianships
  WHERE guardian_user_id = p_guardian_user_id
    AND dependent_player_id = p_dependent_player_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEPENDENT_NOT_FOUND: no active dependent with that id on this account'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE player_id = p_dependent_player_id
      AND status = 'pending_payment'
  ) THEN
    RAISE EXCEPTION 'DEPENDENT_HAS_PENDING_PAYMENT: finish or abandon the dependent''s pending checkout first'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'registration_id', r.id,
           'tournament_id', t.id,
           'tournament_name', t.name,
           'start_date', t.start_date
         ) ORDER BY t.start_date, t.name), '[]'::jsonb)
  INTO v_upcoming
  FROM registrations r
  JOIN tournaments t ON t.id = r.tournament_id
  WHERE r.player_id = p_dependent_player_id
    AND r.status = 'confirmed'
    AND t.status <> 'cancelled'
    AND t.end_date >= (now() AT TIME ZONE t.timezone)::date;

  UPDATE guardianships
  SET status = 'revoked',
      revoked_at = now()
  WHERE id = v_guardianship;

  RETURN jsonb_build_object(
    'guardianship_id', v_guardianship,
    'upcoming_registrations', v_upcoming
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_tournament_paid_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_changed text[] := ARRAY[]::text[];
  v_rescheduling boolean :=
    COALESCE(current_setting('app.reschedule_tournament_id', true), '') = NEW.id::text;
BEGIN
  -- What it costs and what can be won.
  IF NEW.entry_fees IS DISTINCT FROM OLD.entry_fees
     AND NOT (v_rescheduling AND entry_fees_without_validity(NEW.entry_fees) IS NOT DISTINCT FROM entry_fees_without_validity(OLD.entry_fees)) THEN
    v_changed := array_append(v_changed, 'entry_fees');
  END IF;
  IF NEW.prizes IS DISTINCT FROM OLD.prizes THEN
    v_changed := array_append(v_changed, 'prizes');
  END IF;
  -- Increase-only: a raise opens more places and is allowed. Only a draft may
  -- leave it NULL (chk_tournament_max_participants_set), and a draft has no
  -- payments, so a plain comparison is enough.
  IF NEW.max_participants < OLD.max_participants THEN
    v_changed := array_append(v_changed, 'max_participants (can only increase)');
  END IF;
  -- Who the money goes to. Players who paid did so knowing who was running the
  -- event, so a nomination still unaccepted at the first payment simply lapses:
  -- the payout stays with the organizing org.
  IF NEW.beneficiary_organization_id IS DISTINCT FROM OLD.beneficiary_organization_id THEN
    v_changed := array_append(v_changed, 'beneficiary_organization_id');
  END IF;
  IF NEW.beneficiary_accepted_at IS DISTINCT FROM OLD.beneficiary_accepted_at THEN
    v_changed := array_append(v_changed, 'beneficiary_accepted_at');
  END IF;
  -- When and where. Moving the dates after taking payment goes through an
  -- approved reschedule (review_tournament_reschedule), never an edit.
  IF NEW.start_date IS DISTINCT FROM OLD.start_date AND NOT v_rescheduling THEN
    v_changed := array_append(v_changed, 'start_date');
  END IF;
  IF NEW.end_date IS DISTINCT FROM OLD.end_date AND NOT v_rescheduling THEN
    v_changed := array_append(v_changed, 'end_date');
  END IF;
  IF NEW.venue_country IS DISTINCT FROM OLD.venue_country THEN
    v_changed := array_append(v_changed, 'venue_country');
  END IF;
  IF NEW.venue_state IS DISTINCT FROM OLD.venue_state THEN
    v_changed := array_append(v_changed, 'venue_state');
  END IF;
  IF NEW.timezone IS DISTINCT FROM OLD.timezone THEN
    v_changed := array_append(v_changed, 'timezone');
  END IF;
  -- What kind of event, and who may enter.
  IF (NEW.format_type, NEW.rounds, NEW.pairing_system)
     IS DISTINCT FROM (OLD.format_type, OLD.rounds, OLD.pairing_system) THEN
    v_changed := array_append(v_changed, 'format');
  END IF;
  IF (NEW.base_minutes, NEW.increment_seconds, NEW.delay_seconds)
     IS DISTINCT FROM (OLD.base_minutes, OLD.increment_seconds, OLD.delay_seconds) THEN
    v_changed := array_append(v_changed, 'time_control');
  END IF;
  IF NEW.is_fide_rated IS DISTINCT FROM OLD.is_fide_rated THEN
    v_changed := array_append(v_changed, 'is_fide_rated');
  END IF;
  IF NEW.is_mcf_rated IS DISTINCT FROM OLD.is_mcf_rated THEN
    v_changed := array_append(v_changed, 'is_mcf_rated');
  END IF;
  IF NEW.restrictions IS DISTINCT FROM OLD.restrictions THEN
    v_changed := array_append(v_changed, 'restrictions');
  END IF;

  IF array_length(v_changed, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = NEW.id
      AND p.type = 'registration'
      AND p.status = 'paid'
  ) THEN
    RAISE EXCEPTION
      'tournament % has paid registrations; these fields are locked: %',
      NEW.id, array_to_string(v_changed, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;
