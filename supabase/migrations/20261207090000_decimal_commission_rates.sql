-- =============================================================================
-- Decimal commission rates (#856, part of #850).
--
-- A commission rate can have up to 2 decimal places (7.25%), so
-- tournaments.commission_rate and the rate parameter of
-- compute_registration_amounts change from smallint to numeric(5,2). Postgres
-- numeric is exact, so the rounding stays floor(amount * rate / 100): 7.5% of
-- 2501 sen is 187.575, and MCT takes 187.
--
--   tournaments.commission_rate  numeric(5,2). chk_commission_rate widens from
--     0-10 to 0-100, the same bounds as the commission schedule's rates
--     (20261207090100_commission_schedule.sql), which is now what limits the
--     rate.
--
--   compute_registration_amounts(integer, numeric)  replaces the smallint
--     version. An integer rate still resolves to it.
--
--   start_checkout  redefined only to read the rate into a numeric(5,2)
--     variable. A smallint variable would round 7.5 up to 8. The body is
--     otherwise unchanged from 006_payment_functions.sql.
-- =============================================================================

ALTER TABLE tournaments
  DROP CONSTRAINT chk_commission_rate,
  ALTER COLUMN commission_rate TYPE numeric(5,2);

ALTER TABLE tournaments
  ADD CONSTRAINT chk_commission_rate CHECK (commission_rate BETWEEN 0 AND 100);

DROP FUNCTION compute_registration_amounts(integer, smallint);

-- =============================================
-- SHARED COMMISSION MATH (#851, #856)
-- Single source of truth for each registration line item's amounts, used by
-- start_checkout. The player pays the entry fee and nothing more; MCT's
-- commission comes out of the organizer's share, rounded down to the sen
-- (RM25.01 at 8% is 200 sen, RM22.00 is 176, RM25.01 at 7.5% is 187).
--
--   platform_fee = floor(amount * commission_rate / 100)
--   gross        = amount                  (what the player pays)
--   net          = amount - platform_fee   (what the organizer nets)
-- =============================================
CREATE FUNCTION compute_registration_amounts(
  p_amount_cents    integer,
  p_commission_rate numeric,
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
