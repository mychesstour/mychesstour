-- =============================================================================
-- checkout_attempts: functions (#1111)
-- start_checkout writes payments and calls compute_registration_amounts and
-- count_taken_seats, which come with payments (#1112); PL/pgSQL resolves
-- them when it runs.
-- =============================================================================

-- How long a checkout holds its seats: start_checkout sets an attempt's
-- due_at to now() plus this, and the hold lapses then (#1003).
CREATE FUNCTION checkout_hold_interval()
RETURNS interval
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT interval '10 minutes';
$$;

-- Raises UNDER_18 (P0001), which the checkout route maps to the same 422 as
-- its own check, for a participant who is a self-managed minor, whoever
-- pays. Confirmed registrations and settlement aren't touched.
CREATE FUNCTION assert_participant_not_self_managed_minor(p_player_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF self_managed_minor(p_player_id) THEN
    RAISE EXCEPTION 'UNDER_18: a self-managed account holder under 18 can''t register; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_participant_not_self_managed_minor(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_participant_not_self_managed_minor(uuid) TO service_role;

-- Passes when the payer is the participant (#714). Otherwise it needs an
-- active guardianship from the payer to the participant (NOT_GUARDIAN,
-- 42501) whose minor-basis authority hasn't aged out (AGED_OUT, 42501,
-- #721), and takes a FOR SHARE lock on that row until the transaction ends.
-- revoke_dependent locks the same row FOR UPDATE before it looks for a
-- pending payment, so the two serialise. The checkout functions run as the
-- service role, where auth.uid() is NULL, so this is the backstop for the
-- route's can_act_for() check.
CREATE FUNCTION assert_payer_acts_for(
  p_payer_user_id  uuid,
  p_participant_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_basis guardianship_basis;
BEGIN
  IF EXISTS (
    SELECT 1 FROM players
    WHERE id = p_participant_id AND user_id = p_payer_user_id
  ) THEN
    RETURN;
  END IF;

  SELECT basis INTO v_basis
  FROM guardianships
  WHERE guardian_user_id = p_payer_user_id
    AND dependent_player_id = p_participant_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_GUARDIAN: the payer can''t register this participant'
      USING ERRCODE = '42501';
  END IF;

  IF minor_guardianship_aged_out(
       v_basis,
       (SELECT date_of_birth FROM player_details WHERE player_id = p_participant_id)
     ) THEN
    RAISE EXCEPTION 'AGED_OUT: the participant has turned 18, so their guardian can no longer register them'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_payer_acts_for(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_payer_acts_for(uuid, uuid) TO service_role;
-- Raises PROFILE_INCOMPLETE (P0001) for a participant with a required detail
-- missing. The message names the player and the details; DETAIL is
-- {"player_id", "missing"} for the checkout route, which words it for the
-- payer. The names in "missing" are those of src/lib/profile/required-details.ts.
-- A date of birth is NOT NULL, so it can't be missing here.
-- The check is on the player, never on whoever pays, for paid and free
-- tournaments alike (#1199).
CREATE FUNCTION assert_participant_profile_complete(p_player_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_name    text;
  v_missing text[];
BEGIN
  SELECT
    p.first_name || ' ' || p.last_name,
    array_remove(ARRAY[
      CASE WHEN p.gender IS NULL THEN 'gender' END,
      CASE WHEN p.nationality IS NULL THEN 'nationality' END,
      CASE WHEN d.id_hash IS NULL THEN 'identity_document' END
    ], NULL)
  INTO v_name, v_missing
  FROM players p
  JOIN player_details d ON d.player_id = p.id
  WHERE p.id = p_player_id;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'PROFILE_INCOMPLETE: % is missing %', v_name, array_to_string(v_missing, ', ')
      USING ERRCODE = 'P0001',
            DETAIL = jsonb_build_object('player_id', p_player_id, 'missing', v_missing)::text;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_participant_profile_complete(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_participant_profile_complete(uuid) TO service_role;

-- Starts a checkout: one attempt in one tournament, one payments line per
-- participant, holding their seats until due_at. p_items is a JSON array of
-- {player_id, entry_fee_id}, 1 to 10 participants.
--
-- Prices from tournament_entry_fees instead of trusting the route: each
-- participant's fee must be the tournament's and the participant must meet
-- its conditions (FEE_NOT_ELIGIBLE):
--   titled_players  the player's FIDE title is one of titles
--   rating_based    the rating the tournament is rated on (FIDE list for its
--                   time control if is_fide_rated, else national if
--                   is_national_rated, else FIDE then national) is within
--                   min_rating..max_rating; an unrated player qualifies only
--                   for a tier with no min_rating
--   age_based       meets_age_rule (0118) by the age_cutoff: min_age inclusive,
--                   max_age exclusive
--   nationality     the player's nationality is the fee's
--   oku             the player's OKU card is approved (oku_verified)
-- The price is amount_cents, minus early_bird_discount_cents before
-- early_bird_until, or plus late_fee_cents from late_from; fixed here.
-- Commission is the tournament's fixed terms (tournament_details).
--
-- A participant's still-pending attempt elsewhere is superseded: that
-- attempt fails, and its other participants' registrations are cancelled
-- (checkout_superseded). Returns the attempt, its total and due_at, the
-- superseded CHIP purchases (for the route to cancel) and the lines.
--
-- p_shown_total_cents is the total the payer was shown. A higher total now
-- (the early bird ended, or the late fee started, while the page was open)
-- raises PRICE_CHANGED, with the new total in DETAIL, and nothing is
-- written; a lower one goes through. NULL skips the check.
CREATE FUNCTION start_checkout(
  p_payer_user_id     uuid,
  p_tournament_id     uuid,
  p_items             jsonb,
  p_shown_total_cents integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_items            constant integer := 10;
  v_item                 jsonb;
  v_player_id            uuid;
  v_fee_id               smallint;
  v_player_ids           uuid[] := ARRAY[]::uuid[];
  v_t                    tournaments;
  v_details              tournament_details;
  v_fee                  tournament_entry_fees;
  v_player               players;
  v_title                chess_title;
  v_rating               integer;
  v_age_ok               boolean;
  v_price                integer;
  v_amounts              record;
  v_reg                  registrations;
  v_superseded           uuid[];
  v_superseded_purchases jsonb;
  v_attempt_id           uuid;
  v_registration_id      uuid;
  v_payment_id           bigint;
  v_total                integer := 0;
  v_lines                jsonb := '[]'::jsonb;
  v_taken                integer;
  v_due_at               timestamptz := now() + checkout_hold_interval();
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
    BEGIN
      v_player_id := (v_item ->> 'player_id')::uuid;
      v_fee_id    := (v_item ->> 'entry_fee_id')::smallint;
    EXCEPTION WHEN others THEN
      v_player_id := NULL;
    END;
    IF v_player_id IS NULL OR v_fee_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_CART: every participant needs a player_id and an entry_fee_id'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_player_id = ANY (v_player_ids) THEN
      RAISE EXCEPTION 'INVALID_CART: participant % is in the cart twice', v_player_id
        USING ERRCODE = 'P0001';
    END IF;
    v_player_ids := v_player_ids || v_player_id;
  END LOOP;

  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  -- What the route checked before calling, checked again under the lock: a
  -- cancellation approved or registration closed in between commits first.
  IF v_t.status <> 'published' OR v_t.registration_deadline IS NULL
     OR now() >= COALESCE(v_t.registration_closed_at, v_t.registration_deadline) THEN
    RAISE EXCEPTION 'TOURNAMENT_NOT_OPEN: registration for tournament % is not open', p_tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_details FROM tournament_details WHERE tournament_id = p_tournament_id;

  FOREACH v_player_id IN ARRAY v_player_ids LOOP
    PERFORM assert_participant_not_self_managed_minor(v_player_id);
    PERFORM assert_payer_acts_for(p_payer_user_id, v_player_id);
    PERFORM assert_participant_profile_complete(v_player_id);
  END LOOP;

  SELECT array_agg(DISTINCT p.checkout_attempt_id) INTO v_superseded
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND r.player_id = ANY (v_player_ids)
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
      AND player_id = ANY (v_player_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_reg.status = 'confirmed' THEN
      RAISE EXCEPTION 'ALREADY_REGISTERED: participant % is already registered for this tournament', v_reg.player_id
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_superseded IS NOT NULL THEN
    WITH failed AS (
      UPDATE checkout_attempts
      SET status = 'failed'
      WHERE id = ANY (v_superseded)
        AND status = 'pending'
      RETURNING gateway_transaction_id
    )
    SELECT coalesce(jsonb_agg(gateway_transaction_id) FILTER (WHERE gateway_transaction_id IS NOT NULL), '[]'::jsonb)
    INTO v_superseded_purchases
    FROM failed;

    UPDATE registrations r
    SET status              = 'cancelled',
        cancelled_at        = now(),
        cancellation_reason = 'checkout_superseded'
    FROM payments p
    WHERE p.id = r.current_payment_id
      AND p.checkout_attempt_id = ANY (v_superseded)
      AND r.status = 'pending_payment'
      AND (r.player_id IS NULL OR NOT (r.player_id = ANY (v_player_ids)));
  END IF;

  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament_id, p_payer_user_id, 0, v_due_at)
  RETURNING id INTO v_attempt_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_player_id := (v_item ->> 'player_id')::uuid;
    v_fee_id    := (v_item ->> 'entry_fee_id')::smallint;

    SELECT * INTO v_fee
    FROM tournament_entry_fees
    WHERE tournament_id = p_tournament_id AND id = v_fee_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_CART: % is not an entry fee of this tournament', v_fee_id
        USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_player FROM players WHERE id = v_player_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_CART: player % not found', v_player_id USING ERRCODE = 'P0001';
    END IF;

    v_title := NULL;
    v_rating := NULL;
    IF v_fee.tier IN ('titled_players', 'rating_based') THEN
      SELECT fp.title INTO v_title FROM fide_players fp
      WHERE v_player.fide_rating_verified AND fp.id = v_player.fide_id;
      IF v_t.is_fide_rated OR NOT v_t.is_national_rated THEN
        SELECT CASE v_t.time_control_category
                 WHEN 'classical' THEN r.standard
                 WHEN 'rapid'     THEN r.rapid
                 WHEN 'blitz'     THEN r.blitz
               END
        INTO v_rating
        FROM current_fide_rating(v_player) r;
      END IF;
      IF v_rating IS NULL AND NOT v_t.is_fide_rated THEN
        SELECT r.rating INTO v_rating
        FROM player_national_rating_ids n, current_national_rating(n) r
        WHERE n.player_id = v_player_id AND n.country = v_t.venue_country;
      END IF;
    END IF;

    IF v_fee.tier = 'age_based' THEN
      SELECT meets_age_rule(d.date_of_birth, v_t.age_cutoff, v_t.start_date, v_fee.min_age, v_fee.max_age)
      INTO v_age_ok
      FROM player_details d
      WHERE d.player_id = v_player_id;
    END IF;

    IF (v_fee.tier = 'titled_players' AND (v_title IS NULL OR NOT (v_title = ANY (v_fee.titles))))
       OR (v_fee.tier = 'rating_based'
           AND ((v_rating IS NULL AND v_fee.min_rating IS NOT NULL)
                OR v_rating < v_fee.min_rating
                OR v_rating > v_fee.max_rating))
       OR (v_fee.tier = 'age_based'
           AND v_age_ok IS NOT TRUE)
       OR (v_fee.tier = 'nationality' AND v_player.nationality IS DISTINCT FROM v_fee.nationality)
       OR (v_fee.tier = 'oku' AND NOT oku_verified(v_player)) THEN
      RAISE EXCEPTION 'FEE_NOT_ELIGIBLE: participant % does not qualify for entry fee %', v_player_id, v_fee_id
        USING ERRCODE = 'P0001';
    END IF;

    v_price := v_fee.amount_cents
      - CASE WHEN now() < v_fee.early_bird_until THEN v_fee.early_bird_discount_cents ELSE 0 END
      + CASE WHEN now() >= v_fee.late_from THEN v_fee.late_fee_cents ELSE 0 END;

    SELECT * INTO v_amounts
    FROM compute_registration_amounts(v_price, v_details.commission_rate, v_details.commission_min_cents);

    SELECT id INTO v_registration_id
    FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = v_player_id;

    IF v_registration_id IS NULL THEN
      INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status)
      VALUES (v_player_id, p_tournament_id, v_fee_id, 'pending_payment')
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET entry_fee_id        = v_fee_id,
          status              = 'pending_payment',
          cancelled_at        = NULL,
          cancellation_reason = NULL
      WHERE id = v_registration_id;
    END IF;

    INSERT INTO payments (
      checkout_attempt_id, registration_id, tournament_id, entry_fee_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents
    ) VALUES (
      v_attempt_id, v_registration_id, p_tournament_id, v_fee_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents, v_amounts.net_amount_cents
    )
    RETURNING id INTO v_payment_id;

    UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;

    v_total := v_total + v_amounts.gross_amount_cents;
    v_lines := v_lines || jsonb_build_object(
      'player_id', v_player_id,
      'registration_id', v_registration_id,
      'entry_fee_id', v_fee_id,
      'gross_amount_cents', v_amounts.gross_amount_cents
    );
  END LOOP;

  v_taken := count_taken_seats(p_tournament_id);
  IF v_taken > v_t.max_participants THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_taken, v_t.max_participants
      USING ERRCODE = 'P0001';
  END IF;

  IF v_total > p_shown_total_cents THEN
    RAISE EXCEPTION 'PRICE_CHANGED: the total is now % sen, the payer was shown %', v_total, p_shown_total_cents
      USING ERRCODE = 'P0001', DETAIL = v_total::text;
  END IF;

  UPDATE checkout_attempts SET total_gross_cents = v_total WHERE id = v_attempt_id;

  RETURN jsonb_build_object(
    'checkout_attempt_id', v_attempt_id,
    'total_gross_cents', v_total,
    'due_at', v_due_at,
    'superseded_purchase_ids', coalesce(v_superseded_purchases, '[]'::jsonb),
    'items', v_lines
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION start_checkout(uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION start_checkout(uuid, uuid, jsonb, integer) TO service_role;
