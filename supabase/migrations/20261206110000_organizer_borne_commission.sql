-- =============================================================================
-- 8% platform commission, always borne by the organizer (#851, part of #850).
--
-- Players pay exactly the entry fee. The commission is deducted from the
-- organizer's revenue, and organizers no longer choose whether to pass it on
-- or split it, so tournaments.organizer_commission_pct is dropped. MCT's
-- commission still rounds down to the sen: floor(entry_fee_cents * 8 / 100),
-- so RM25.01 gives 200 sen and RM22.00 gives 176.
--
--   commission_rate  defaults to 8 (was 10). Every tournament with no paid
--     registration (drafts, unpaid published ones, pending_funding) moves to
--     8. A tournament with a paid registration keeps its rate, which
--     guard_tournament_paid_fields freezes. #856 replaces the fixed default
--     with a commission schedule and fixes each tournament's rate when it's
--     published.
--
--   organizer_commission_pct  dropped, with its CHECK. Tournaments that had
--     passed some of the commission to players (59 on staging when this was
--     written, all with paid registrations) charge any later registration the
--     entry fee alone, with the commission at their frozen rate coming out of
--     the organizer's revenue. Payments already made keep their own amounts:
--     the ledger is a snapshot, and refunds copy it. Production had no
--     tournaments.
--
--   compute_registration_amounts(amount, rate)  loses the organizer-share
--     parameter. It still returns the five ledger amounts:
--       platform_fee         = floor(amount * commission_rate / 100)
--       organizer_commission = platform_fee
--       player_commission    = 0
--       gross                = amount   (what the player pays)
--       net                  = amount - platform_fee   (what the organizer nets)
--     The payments columns organizer_commission_cents and
--     player_commission_cents stay: older rows carry a player share, refund
--     rows copy them, and tournament_payout_summary reads the ledger.
--
--   start_checkout, the only function that calls it, and
--   guard_tournament_paid_fields, which listed the dropped column, are
--   redefined without it. create_registration_with_payment and
--   start_new_payment_attempt are wrappers around start_checkout
--   (20261206090000_checkout_attempts.sql) and don't change.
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
  OUT platform_fee_cents         integer,
  OUT organizer_commission_cents integer,
  OUT player_commission_cents    integer,
  OUT gross_amount_cents         integer,
  OUT net_amount_cents           integer
)
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  platform_fee_cents         := FLOOR(p_amount_cents::numeric * p_commission_rate / 100)::integer;
  organizer_commission_cents := platform_fee_cents;
  player_commission_cents    := 0;
  gross_amount_cents         := p_amount_cents;
  net_amount_cents           := p_amount_cents - platform_fee_cents;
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
      gross_amount_cents, platform_fee_cents, organizer_commission_cents,
      player_commission_cents, net_amount_cents, fee_tier, currency, status,
      checkout_attempt_id
    ) VALUES (
      'registration', p_tournament_id, v_registration_id, p_payer_user_id, v_organization_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents,
      v_amounts.organizer_commission_cents, v_amounts.player_commission_cents,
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

ALTER TABLE tournaments DROP COLUMN organizer_commission_pct;
