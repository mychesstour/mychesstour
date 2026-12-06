-- =============================================================================
-- 8% platform commission, always borne by the organizer (#851, part of #850).
--
-- Players pay exactly the entry fee. The commission is deducted from the
-- organizer's revenue, and organizers no longer choose whether to pass it on
-- or split it. MCT's commission still rounds down to the sen:
-- floor(entry_fee_cents * 8 / 100), so RM25.01 gives 200 sen and RM22.00
-- gives 176.
--
--   commission_rate  defaults to 8 (was 10), and every tournament with no
--     paid registration moves to 8. A tournament with a paid registration
--     keeps its rate, which guard_tournament_paid_fields freezes. #856
--     replaces the fixed default with a commission schedule and fixes each
--     tournament's rate when it's published.
--
--   tournaments.organizer_commission_pct  dropped, with its CHECK.
--
--   payments.organizer_commission_cents, payments.player_commission_cents
--     dropped. With no player share, platform_fee_cents is the whole
--     commission and always the organizer's, so the split columns would only
--     repeat it. Existing rows aren't migrated: staging is reset and reseeded,
--     and production had no payments.
--
--   compute_registration_amounts(amount, rate)  loses the organizer-share
--     parameter and returns three amounts:
--       platform_fee = floor(amount * commission_rate / 100)
--       gross        = amount                  (what the player pays)
--       net          = amount - platform_fee   (what the organizer nets)
--
-- Redefined because they named a dropped column:
--   start_checkout (the only caller of compute_registration_amounts;
--     create_registration_with_payment and start_new_payment_attempt wrap it
--     and don't change), guard_tournament_paid_fields, settle_refund,
--     settle_payout, settle_prize_funding and settle_prize_award. Bodies are
--     otherwise unchanged from 20261206090000_checkout_attempts.sql,
--     003_functions_triggers.sql and 006_payment_functions.sql.
-- =============================================================================

ALTER TABLE tournaments ALTER COLUMN commission_rate SET DEFAULT 8;

UPDATE tournaments t
SET commission_rate = 8
WHERE t.commission_rate <> 8
  AND NOT EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = t.id
      AND p.type = 'registration'
      AND p.status = 'paid'
  );

DROP FUNCTION compute_registration_amounts(integer, smallint, smallint);

CREATE FUNCTION compute_registration_amounts(
  p_amount_cents    integer,
  p_commission_rate smallint,
  OUT platform_fee_cents integer,
  OUT gross_amount_cents integer,
  OUT net_amount_cents   integer
)
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  platform_fee_cents := FLOOR(p_amount_cents::numeric * p_commission_rate / 100)::integer;
  gross_amount_cents := p_amount_cents;
  net_amount_cents   := p_amount_cents - platform_fee_cents;
END;
$$;

CREATE OR REPLACE FUNCTION start_checkout(
  p_payer_user_id uuid,
  p_tournament_id uuid,
  p_items         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_items                constant integer := 10;
  v_item                     jsonb;
  v_user_id                  uuid;
  v_fee_tier                 varchar(50);
  v_amount_cents             integer;
  v_user_ids                 uuid[] := ARRAY[]::uuid[];
  v_max                      integer;
  v_commission_rate          smallint;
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
    IF v_reg.status IN ('confirmed', 'forfeited') THEN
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
      INSERT INTO registrations (user_id, tournament_id, fee_tier, status, registered_by)
      VALUES (v_user_id, p_tournament_id, v_fee_tier, 'pending_payment',
              NULLIF(p_payer_user_id, v_user_id))
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET registered_by       = NULLIF(p_payer_user_id, v_user_id),
          fee_tier            = v_fee_tier,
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
$$;

CREATE OR REPLACE FUNCTION guard_tournament_paid_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed text[] := ARRAY[]::text[];
BEGIN
  -- What it costs and what can be won.
  IF NEW.entry_fees IS DISTINCT FROM OLD.entry_fees THEN
    v_changed := array_append(v_changed, 'entry_fees');
  END IF;
  IF NEW.prizes IS DISTINCT FROM OLD.prizes THEN
    v_changed := array_append(v_changed, 'prizes');
  END IF;
  -- Increase-only: a raise opens more places and is allowed. (NOT NULL, so a
  -- plain comparison is enough.)
  IF NEW.max_participants < OLD.max_participants THEN
    v_changed := array_append(v_changed, 'max_participants (can only increase)');
  END IF;
  IF NEW.commission_rate IS DISTINCT FROM OLD.commission_rate THEN
    v_changed := array_append(v_changed, 'commission_rate');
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
  -- When and where. A tournament that has to move after taking payment is a
  -- cancellation with refunds, not an edit.
  IF NEW.start_date IS DISTINCT FROM OLD.start_date THEN
    v_changed := array_append(v_changed, 'start_date');
  END IF;
  IF NEW.end_date IS DISTINCT FROM OLD.end_date THEN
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
  IF NEW.format IS DISTINCT FROM OLD.format THEN
    v_changed := array_append(v_changed, 'format');
  END IF;
  IF NEW.time_control IS DISTINCT FROM OLD.time_control THEN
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
$$;

CREATE OR REPLACE FUNCTION settle_refund(
  p_refund_id      uuid,
  p_chip_refund_id varchar(255),
  p_paid           boolean,
  p_payment_method varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund   refunds;
  v_src      payments;
  v_settled  boolean := false;
BEGIN
  SELECT * INTO v_refund FROM refunds WHERE id = p_refund_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund % not found', p_refund_id USING ERRCODE = 'P0002';
  END IF;

  -- Already processed → idempotent no-op (a late/duplicate webhook or a
  -- sync+webhook race). Report back without touching the ledger.
  IF v_refund.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'refund_id', v_refund.id,
      'registration_id', v_refund.registration_id,
      'already_processed', true,
      'settled', true,
      'newly_settled', false,
      'newly_failed', false
    );
  END IF;

  IF p_paid THEN
    -- Source the original paid registration payment to mirror its amounts. If it
    -- can't be found the money model is inconsistent — fail loudly rather than
    -- book a malformed refund row.
    SELECT p.* INTO v_src
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = v_refund.registration_id
      AND p.type = 'registration'
      AND p.status = 'paid';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'no paid registration payment for refund %', p_refund_id USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, chip_transaction_id, status, paid_at
    ) VALUES (
      'refund', v_src.tournament_id, v_src.registration_id, v_src.user_id, v_src.organization_id,
      v_src.gross_amount_cents, v_src.platform_fee_cents, v_src.net_amount_cents, v_src.currency,
      p_payment_method, p_chip_refund_id, 'paid', now()
    );

    UPDATE refunds
      SET status         = 'approved',
          chip_refund_id = p_chip_refund_id,
          reviewed_at    = COALESCE(reviewed_at, now()),
          processed_at   = now()
      WHERE id = p_refund_id;

    v_settled := true;
  ELSE
    -- Failure: record the CHIP refund id for traceability but leave the refund
    -- pending/unprocessed so a retry can re-fire it.
    UPDATE refunds
      SET chip_refund_id = COALESCE(p_chip_refund_id, chip_refund_id),
          failed_at      = COALESCE(failed_at, now())
      WHERE id = p_refund_id;
  END IF;

  RETURN jsonb_build_object(
    'refund_id', v_refund.id,
    'registration_id', v_refund.registration_id,
    'already_processed', false,
    'settled', v_settled,
    'newly_settled', v_settled,
    'newly_failed', NOT p_paid AND v_refund.failed_at IS NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION settle_payout(
  p_payout_id                uuid,
  p_chip_send_instruction_id bigint,
  p_paid                     boolean,
  p_amount_cents             integer DEFAULT NULL,
  p_receipt_url              text DEFAULT NULL,
  p_failure_reason           text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout      payouts;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_payout boolean := false;
BEGIN
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout % not found', p_payout_id USING ERRCODE = 'P0002';
  END IF;

  IF v_payout.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'payout_id',         v_payout.id,
      'tournament_id',     v_payout.tournament_id,
      'already_processed', true,
      'settled',           true,
      'paid',              v_payout.status = 'paid',
      'paid_after_failed', p_paid AND v_payout.status = 'failed'
    );
  END IF;

  v_instruction := COALESCE(p_chip_send_instruction_id, v_payout.chip_send_instruction_id);

  IF p_paid THEN
    IF v_instruction IS NULL THEN
      RAISE EXCEPTION 'payout % settled as paid with no send instruction id', p_payout_id
        USING ERRCODE = 'P0001';
    END IF;

    v_settled := COALESCE(p_amount_cents, v_payout.amount_cents);
    IF v_settled <= 0 THEN
      RAISE EXCEPTION 'payout % settled with a non-positive amount (%)', p_payout_id, v_settled
        USING ERRCODE = 'P0001';
    END IF;

    v_over_payout := v_settled > available_payout_cents(v_payout.tournament_id, p_payout_id);

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, chip_transaction_id, status, paid_at
    ) VALUES (
      'organizer_payout', v_payout.tournament_id, NULL, v_payout.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'send_' || v_instruction, 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE payouts
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
          chip_send_instruction_id = v_instruction,
          chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
          failure_reason           = NULL,
          processed_at             = now()
      WHERE id = p_payout_id;
  ELSE
    UPDATE payouts
      SET status                   = 'failed',
          chip_send_instruction_id = v_instruction,
          failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
          processed_at             = now()
      WHERE id = p_payout_id;
  END IF;

  RETURN jsonb_build_object(
    'payout_id',         v_payout.id,
    'tournament_id',     v_payout.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_payout',       v_over_payout
  );
END;
$$;

CREATE OR REPLACE FUNCTION settle_prize_funding(
  p_funding_id     uuid,
  p_paid           boolean,
  p_amount_cents   integer DEFAULT NULL,
  p_payment_method varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_funding         prize_fundings;
  v_tournament_id   uuid;
  v_org_id          uuid;
  v_payment_id      uuid;
  v_amount_mismatch boolean := false;
  v_newly_paid      boolean := false;
  v_went_live       boolean := false;
BEGIN
  -- Tournament lock first, then the row, as everywhere else:
  -- reconcile_prize_funding_requests locks in that order, and this may release
  -- the tournament.
  SELECT tournament_id INTO v_tournament_id FROM prize_fundings WHERE id = p_funding_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize funding % not found', p_funding_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM tournaments WHERE id = v_tournament_id FOR UPDATE;

  SELECT * INTO v_funding FROM prize_fundings WHERE id = p_funding_id FOR UPDATE;

  IF p_paid THEN
    IF v_funding.status <> 'paid' THEN
      IF p_amount_cents IS NOT NULL AND p_amount_cents <> v_funding.amount_cents THEN
        v_amount_mismatch := true;
      ELSE
        SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_funding.tournament_id;

        INSERT INTO payments (
          type, tournament_id, user_id, organization_id,
          gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
          payment_method, chip_transaction_id, status, paid_at
        ) VALUES (
          'prize_funding', v_funding.tournament_id, NULL, v_org_id,
          v_funding.amount_cents, 0, v_funding.amount_cents, 'MYR',
          p_payment_method, v_funding.chip_transaction_id, 'paid', now()
        )
        RETURNING id INTO v_payment_id;

        UPDATE prize_fundings
          SET status         = 'paid',
              payment_id     = v_payment_id,
              paid_at        = now(),
              payment_method = COALESCE(p_payment_method, payment_method)
          WHERE id = p_funding_id;

        v_newly_paid := true;
        -- The payment that completes the pool lists the tournament.
        v_went_live := release_funded_tournament(v_funding.tournament_id);
      END IF;
    END IF;
  ELSIF v_funding.status = 'pending' THEN
    UPDATE prize_fundings SET status = 'failed' WHERE id = p_funding_id;
  END IF;

  RETURN jsonb_build_object(
    'funding_id',        p_funding_id,
    'tournament_id',     v_funding.tournament_id,
    'already_processed', v_funding.status = 'paid',
    'amount_mismatch',   v_amount_mismatch,
    'newly_paid',        v_newly_paid,
    'went_live',         v_went_live
  );
END;
$$;

CREATE OR REPLACE FUNCTION settle_prize_award(
  p_award_id                 uuid,
  p_chip_send_instruction_id bigint,
  p_paid                     boolean,
  p_amount_cents             integer DEFAULT NULL,
  p_receipt_url              text DEFAULT NULL,
  p_failure_reason           text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_award       prize_awards;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_award  boolean := false;
BEGIN
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'award_id',          v_award.id,
      'tournament_id',     v_award.tournament_id,
      'already_processed', true,
      'settled',           true,
      'paid',              v_award.status = 'paid',
      'paid_after_failed', p_paid AND v_award.status = 'failed'
    );
  END IF;

  v_instruction := COALESCE(p_chip_send_instruction_id, v_award.chip_send_instruction_id);

  IF p_paid THEN
    IF v_instruction IS NULL THEN
      RAISE EXCEPTION 'prize award % settled as paid with no send instruction id', p_award_id
        USING ERRCODE = 'P0001';
    END IF;

    v_settled := COALESCE(p_amount_cents, v_award.amount_cents);
    IF v_settled <= 0 THEN
      RAISE EXCEPTION 'prize award % settled with a non-positive amount (%)', p_award_id, v_settled
        USING ERRCODE = 'P0001';
    END IF;

    v_over_award := v_settled > available_prize_pool_cents(v_award.tournament_id, p_award_id);

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, chip_transaction_id, status, paid_at
    ) VALUES (
      'player_prize', v_award.tournament_id, v_award.user_id, v_award.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'send_' || v_instruction, 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE prize_awards
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
          chip_send_instruction_id = v_instruction,
          chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
          failure_reason           = NULL,
          processed_at             = now()
      WHERE id = p_award_id;
  ELSE
    UPDATE prize_awards
      SET status                   = 'failed',
          chip_send_instruction_id = v_instruction,
          failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
          processed_at             = now()
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'award_id',          v_award.id,
    'tournament_id',     v_award.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_award',        v_over_award
  );
END;
$$;

ALTER TABLE tournaments DROP COLUMN organizer_commission_pct;

ALTER TABLE payments
  DROP COLUMN organizer_commission_cents,
  DROP COLUMN player_commission_cents;
