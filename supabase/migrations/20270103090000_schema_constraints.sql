-- =============================================================================
-- Make schema constraints match what the app assumes (#953, from the #861
-- review). Every rule below was checked against staging data first; only
-- organizations.phone needed a data fix.
--
-- Two-way status CHECKs. A column that is set in exactly one state is checked
-- both ways, (state) = (column IS NOT NULL), so neither side can drift. A
-- *_by column with ON DELETE SET NULL stays out: account deletion would break
-- it. Where a state is reached without the usual step, the CHECK says so:
--   payouts        an automatic payout is approved without a review, so
--                  reviewed_at is set exactly for a reviewed early payout
--   prize_awards   a withdrawn award is rejected with no reviewer and no reason
--
-- Other constraints:
--   tournaments.organization_id and payments.organization_id are NOT NULL and
--     ON DELETE RESTRICT (they were SET NULL; organizations are soft-deleted,
--     so only a hard delete could have orphaned a tournament with money on
--     it). queue_payout loses its "no organizing organization" branch.
--   organizations.entity_type NOT NULL, and a registration number exactly
--     when the entity isn't an individual. payout_recipient_problem loses its
--     'entity_type_missing' answer, which can no longer happen.
--   organizations.phone is E.164 (any country). Existing values that start
--     with + lose their separators (+6012-3456789 becomes +60123456789);
--     anything else can't be converted without a country, and is cleared.
--   OKU: the rejection reason exactly when rejected, reviewed_at exactly when
--     verified or rejected, and a card on file exactly when the status isn't
--     'none'. A verified card is never purged: only withdrawing it clears the
--     path, and that resets the status to 'none' in the same update.
--   max_participants > 0, net = gross - platform fee, refunds > 0, a funder
--     email that looks like one, one row per stored document, and
--     sensitive_data_consents.granted_by ON DELETE RESTRICT (it had none; SET
--     NULL would break chk_consent_on_behalf).
--   Not added: "a cancelled funding is never paid". A late payment on a
--     superseded funding link is real money, and settle_prize_funding records
--     it as paid on purpose (prize_funding_requests.sql R1).
--
-- Types:
--   currency is char(3) ISO 4217 on checkout_attempts and payments.
--   registrations.fee_tier and payments.fee_tier become registration_fee_tier;
--     start_checkout refuses an unknown tier as INVALID_CART instead of
--     storing it.
--   registrations.cancellation_reason becomes registration_cancellation_reason.
--     choose_reschedule_option wrote an English sentence; it now writes
--     'rescheduled_refund', and existing rows are converted.
--   refunds.reason becomes refund_reason.
--
-- record_chargeback_reversal turned a chargeback's ledger row from 'paid' to
-- 'failed' and kept paid_at. It now clears paid_at too, so the row agrees with
-- chk_payment_paid_at; the chargeback keeps when it opened and resolved, and the
-- audit log keeps the earlier paid_at.
-- =============================================================================

-- ---- organizations -----------------------------------------------------------

UPDATE organizations
   SET phone = '+' || regexp_replace(phone, '[^0-9]', '', 'g')
 WHERE phone ~ '^\s*\+';
UPDATE organizations
   SET phone = NULL
 WHERE phone IS NOT NULL AND phone !~ '^\+[1-9][0-9]{6,14}$';

ALTER TABLE organizations
  ALTER COLUMN phone TYPE varchar(16),
  ALTER COLUMN entity_type SET NOT NULL,
  ADD CONSTRAINT chk_organization_phone_e164
    CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  ADD CONSTRAINT chk_organization_registration_number
    CHECK ((entity_type = 'individual') = (registration_number IS NULL)),
  ADD CONSTRAINT chk_organization_reviewed_at
    CHECK ((approval_status <> 'pending') = (reviewed_at IS NOT NULL)),
  ADD CONSTRAINT chk_organization_rejection_reason
    CHECK ((approval_status = 'rejected') = (rejection_reason IS NOT NULL));

ALTER TABLE organization_application_events
  DROP CONSTRAINT chk_application_event_reason,
  ADD CONSTRAINT chk_application_event_reason
    CHECK ((event = 'rejected') = (reason IS NOT NULL));

ALTER TABLE organization_documents
  ADD CONSTRAINT uniq_organization_documents_storage_path UNIQUE (storage_path);

-- ---- bank accounts --------------------------------------------------------

ALTER TABLE organization_bank_accounts
  DROP CONSTRAINT chk_bank_verified_at,
  ADD CONSTRAINT chk_bank_verified_at
    CHECK ((status = 'verified') = (verified_at IS NOT NULL)),
  ADD CONSTRAINT chk_bank_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL));

ALTER TABLE player_bank_accounts
  DROP CONSTRAINT chk_player_bank_verified_at,
  ADD CONSTRAINT chk_player_bank_verified_at
    CHECK ((status = 'verified') = (verified_at IS NOT NULL)),
  ADD CONSTRAINT chk_player_bank_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL));

-- ---- players ----------------------------------------------------------------

ALTER TABLE player_profiles
  ADD CONSTRAINT chk_oku_rejection_reason
    CHECK ((oku_status = 'rejected') = (oku_rejection_reason IS NOT NULL)),
  ADD CONSTRAINT chk_oku_reviewed_at
    CHECK ((oku_status IN ('verified', 'rejected')) = (oku_reviewed_at IS NOT NULL)),
  ADD CONSTRAINT chk_oku_document_path
    CHECK ((oku_status <> 'none') = (oku_document_path IS NOT NULL));

ALTER TABLE sensitive_data_consents
  DROP CONSTRAINT sensitive_data_consents_granted_by_fkey,
  ADD CONSTRAINT sensitive_data_consents_granted_by_fkey
    FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE RESTRICT;

-- ---- tournaments --------------------------------------------------------------

ALTER TABLE tournaments
  ALTER COLUMN organization_id SET NOT NULL,
  DROP CONSTRAINT tournaments_organization_id_fkey,
  ADD CONSTRAINT tournaments_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  ADD CONSTRAINT chk_tournament_draft_slug
    CHECK ((status = 'draft') = (slug IS NULL)),
  ADD CONSTRAINT chk_tournament_draft_published_at
    CHECK ((status = 'draft') = (published_at IS NULL)),
  ADD CONSTRAINT chk_tournament_draft_registration_closed_at
    CHECK ((status = 'draft') = (registration_closed_at IS NULL)),
  ADD CONSTRAINT chk_tournament_max_participants
    CHECK (max_participants > 0);

ALTER TABLE tournament_cancellation_requests
  ADD CONSTRAINT chk_cancellation_review_shape
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL)),
  ADD CONSTRAINT chk_cancellation_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL));

ALTER TABLE tournament_reschedule_requests
  ADD CONSTRAINT chk_reschedule_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL));

ALTER TABLE tournament_reschedule_choices
  DROP CONSTRAINT chk_reschedule_choice_refund,
  ADD CONSTRAINT chk_reschedule_choice_refund
    CHECK ((choice IS NOT DISTINCT FROM 'refund') = (refund_id IS NOT NULL));

-- ---- money --------------------------------------------------------------------

CREATE TYPE registration_fee_tier AS ENUM
  ('standard', 'early_bird', 'titled_players', 'rating_based', 'age_based');
CREATE TYPE registration_cancellation_reason AS ENUM
  ('checkout_superseded', 'payment_expired', 'rescheduled_refund');
CREATE TYPE refund_reason AS ENUM
  ('tournament_cancelled', 'tournament_rescheduled', 'chip_dashboard');

UPDATE registrations
   SET cancellation_reason = 'rescheduled_refund'
 WHERE cancellation_reason = 'Took a refund after the tournament was rescheduled';

ALTER TABLE registrations
  ALTER COLUMN fee_tier TYPE registration_fee_tier
    USING fee_tier::registration_fee_tier,
  ALTER COLUMN cancellation_reason TYPE registration_cancellation_reason
    USING cancellation_reason::registration_cancellation_reason;

ALTER TABLE checkout_attempts
  ALTER COLUMN currency DROP DEFAULT,
  ALTER COLUMN currency TYPE char(3),
  ALTER COLUMN currency SET DEFAULT 'MYR',
  ADD CONSTRAINT chk_checkout_attempt_currency CHECK (currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT chk_checkout_attempt_paid_at
    CHECK ((status = 'paid') = (paid_at IS NOT NULL));

ALTER TABLE payments
  ALTER COLUMN currency DROP DEFAULT,
  ALTER COLUMN currency TYPE char(3),
  ALTER COLUMN currency SET DEFAULT 'MYR',
  ALTER COLUMN fee_tier TYPE registration_fee_tier
    USING fee_tier::registration_fee_tier,
  ALTER COLUMN organization_id SET NOT NULL,
  DROP CONSTRAINT payments_organization_id_fkey,
  ADD CONSTRAINT payments_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  ADD CONSTRAINT chk_payment_currency CHECK (currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT chk_payment_paid_at
    CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  ADD CONSTRAINT chk_payment_net_amount
    CHECK (net_amount_cents = gross_amount_cents - platform_fee_cents);

ALTER TABLE refunds
  ALTER COLUMN reason TYPE refund_reason USING reason::refund_reason,
  ADD CONSTRAINT chk_refund_amount_positive CHECK (refund_amount_cents > 0),
  ADD CONSTRAINT chk_refund_reviewed_at_shape
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL));

ALTER TABLE payouts
  ADD CONSTRAINT chk_payout_review_shape
    CHECK ((kind = 'early' AND approval <> 'pending') = (reviewed_at IS NOT NULL)),
  ADD CONSTRAINT chk_payout_rejection_reason
    CHECK ((approval = 'rejected') = (rejection_reason IS NOT NULL)),
  ADD CONSTRAINT chk_payout_payment
    CHECK ((status = 'paid') = (payment_id IS NOT NULL)),
  ADD CONSTRAINT chk_payout_failure_reason
    CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  ADD CONSTRAINT chk_payout_processed_at
    CHECK ((status IN ('paid', 'failed')) = (processed_at IS NOT NULL));

ALTER TABLE prize_awards
  ADD CONSTRAINT chk_prize_award_review_shape
    CHECK ((approval <> 'pending' AND withdrawn_at IS NULL) = (reviewed_at IS NOT NULL)),
  ADD CONSTRAINT chk_prize_award_rejection_reason
    CHECK ((approval = 'rejected' AND withdrawn_at IS NULL) = (rejection_reason IS NOT NULL)),
  ADD CONSTRAINT chk_prize_award_payment
    CHECK ((status = 'paid') = (payment_id IS NOT NULL)),
  ADD CONSTRAINT chk_prize_award_failure_reason
    CHECK ((status = 'failed') = (failure_reason IS NOT NULL));

ALTER TABLE prize_fundings
  ADD CONSTRAINT chk_prize_funding_email
    CHECK (funder_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$');

-- ---- functions ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION start_checkout(p_payer_user_id uuid, p_tournament_id uuid, p_items jsonb)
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
    IF NOT (v_fee_tier = ANY (enum_range(NULL::registration_fee_tier)::text[])) THEN
      RAISE EXCEPTION 'INVALID_CART: % is not a fee tier', v_fee_tier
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
      VALUES (v_user_id, p_tournament_id, v_fee_tier::registration_fee_tier, 'pending_payment')
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET fee_tier            = v_fee_tier::registration_fee_tier,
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
      v_amounts.net_amount_cents, v_fee_tier::registration_fee_tier, 'MYR', 'pending',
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

CREATE OR REPLACE FUNCTION choose_reschedule_option(p_registration_id uuid, p_actor_id uuid, p_choice reschedule_choice)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_choice        tournament_reschedule_choices;
  v_request       tournament_reschedule_requests;
  v_registration  registrations;
  v_status        tournament_status;
  v_amount        integer;
  v_refund_id     uuid;
  v_now           timestamptz := now();
BEGIN
  IF p_choice IS NULL THEN
    RAISE EXCEPTION 'a choice is required' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_choice
    FROM tournament_reschedule_choices c
    JOIN tournament_reschedule_requests q ON q.id = c.request_id
    WHERE c.registration_id = p_registration_id
      AND q.status = 'approved'
    ORDER BY q.reviewed_at DESC
    LIMIT 1
    FOR UPDATE OF c;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reschedule choice for registration %', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request FROM tournament_reschedule_requests WHERE id = v_choice.request_id;

  SELECT * INTO v_registration FROM registrations WHERE id = p_registration_id FOR UPDATE;

  IF p_actor_id IS NULL OR NOT (
    p_actor_id = v_registration.user_id
    OR EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.guardian_user_id = p_actor_id
        AND g.dependent_user_id = v_registration.user_id
        AND g.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  IF v_choice.choice = 'refund' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: already_refunded' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.choice_deadline <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: deadline_passed' USING ERRCODE = 'P0001';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_registration.tournament_id;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_registration.status <> 'confirmed' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
  END IF;

  IF p_choice = 'refund' THEN
    SELECT p.gross_amount_cents INTO v_amount
      FROM payments p
      WHERE p.id = v_registration.current_payment_id
        AND p.type = 'registration'
        AND p.status = 'paid';

    IF v_amount IS NULL THEN
      RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO refunds (
      registration_id, refund_amount_cents, reason, status, requested_by, requested_at
    )
    VALUES (p_registration_id, v_amount, 'tournament_rescheduled', 'pending', p_actor_id, v_now)
    ON CONFLICT (registration_id) WHERE (status <> 'rejected') DO NOTHING
    RETURNING id INTO v_refund_id;

    IF v_refund_id IS NULL THEN
      SELECT id INTO v_refund_id
        FROM refunds
        WHERE registration_id = p_registration_id AND status <> 'rejected';
    END IF;

    UPDATE registrations
      SET status = 'withdrawn',
          cancelled_at = v_now,
          cancellation_reason = 'rescheduled_refund'
      WHERE id = p_registration_id;
  END IF;

  UPDATE tournament_reschedule_choices
    SET choice = p_choice,
        chosen_by = p_actor_id,
        chosen_at = v_now,
        refund_id = v_refund_id
    WHERE request_id = v_choice.request_id
      AND registration_id = p_registration_id;

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'tournament_id', v_registration.tournament_id,
    'request_id', v_choice.request_id,
    'choice', p_choice,
    'refund_id', v_refund_id,
    'chosen_at', v_now
  );
END;
$function$;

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

CREATE OR REPLACE FUNCTION record_chargeback_reversal(p_chip_payment_id character varying, p_chip_purchase_id character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id       uuid;
  v_cb       chargebacks;
  v_restored integer;
BEGIN
  SELECT id INTO v_id FROM chargebacks
  WHERE chip_payment_id = p_chip_payment_id OR reversal_chip_payment_id = p_chip_payment_id;

  IF v_id IS NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END INTO v_id
    FROM chargebacks
    WHERE chip_purchase_id = p_chip_purchase_id AND status <> 'reversed';
  END IF;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_chargeback');
  END IF;

  PERFORM 1 FROM tournaments
  WHERE id = (SELECT tournament_id FROM chargebacks WHERE id = v_id) FOR UPDATE;
  SELECT * INTO v_cb FROM chargebacks WHERE id = v_id FOR UPDATE;

  IF v_cb.status = 'reversed' THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_cb.id, 'tournament_id', v_cb.tournament_id
    );
  END IF;

  UPDATE chargebacks
  SET status = 'reversed',
      resolved_at = now(),
      resolved_by = NULL,
      reversal_chip_payment_id = CASE
        WHEN p_chip_payment_id IS DISTINCT FROM chip_payment_id THEN p_chip_payment_id
      END
  WHERE id = v_cb.id;

  WITH restored AS (
    UPDATE payments SET status = 'failed', paid_at = NULL
    WHERE chargeback_id = v_cb.id AND status = 'paid'
    RETURNING gross_amount_cents
  )
  SELECT COALESCE(SUM(gross_amount_cents), 0)::integer INTO v_restored FROM restored;

  RETURN jsonb_build_object(
    'recorded',       true,
    'chargeback_id',  v_cb.id,
    'tournament_id',  v_cb.tournament_id,
    'kind',           CASE WHEN v_cb.checkout_attempt_id IS NOT NULL THEN 'registration' ELSE 'prize_funding' END,
    'restored_cents', v_restored
  );
END;
$function$;

CREATE OR REPLACE FUNCTION payout_recipient_problem(p_org_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_org organizations;
BEGIN
  SELECT * INTO v_org FROM organizations WHERE id = p_org_id AND deleted_at IS NULL;

  IF NOT FOUND OR v_org.approval_status <> 'approved' THEN
    RETURN 'organization_not_approved';
  END IF;
  IF v_org.agreement_version IS DISTINCT FROM current_organizer_agreement_version() THEN
    RETURN 'agreement_not_current';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM organization_bank_accounts b
    WHERE b.organization_id = p_org_id
      AND b.is_active
      AND b.status = 'verified'
      AND b.chip_bank_account_id IS NOT NULL
  ) THEN
    RETURN 'bank_account_not_verified';
  END IF;

  RETURN NULL;
END;
$function$;
