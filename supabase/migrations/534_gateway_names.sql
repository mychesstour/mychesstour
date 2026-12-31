-- =============================================================================
-- Name the payment gateway's ids after the gateway, not after CHIP (#1282, ADR 0048)
--
-- CHIP is the gateway today. Its name was in columns, an enum value, indexes and
-- functions, so moving to another gateway would have meant changing all of them.
-- They say "gateway" now, and only the code that talks to CHIP says CHIP.
--
-- Postgres carries a renamed column into views, policies, constraints and
-- indexes, but not into function bodies, so every function that used one is
-- recreated here. Nothing else about them changes: the bodies are the latest
-- ones (463, 525, 531 and 533).
--
-- Audit rows from before this keep the old column names in their snapshots.
-- purge_account_audit_logs keeps the id of a purchase under both names.
-- =============================================================================

ALTER TABLE checkout_attempts RENAME COLUMN chip_purchase_id TO gateway_transaction_id;
ALTER TABLE checkout_refunds RENAME COLUMN chip_refund_id TO gateway_refund_id;
ALTER TABLE chargebacks RENAME COLUMN chip_purchase_id TO gateway_transaction_id;
ALTER TABLE chargebacks RENAME COLUMN chip_payment_id TO gateway_chargeback_id;
ALTER TABLE chargebacks RENAME COLUMN reversal_chip_payment_id TO gateway_reversal_id;
ALTER TABLE payouts RENAME COLUMN chip_send_instruction_id TO gateway_payout_id;
ALTER TABLE payouts RENAME COLUMN chip_receipt_url TO gateway_receipt_url;
ALTER TABLE organization_bank_accounts RENAME COLUMN chip_bank_account_id TO gateway_bank_account_id;
ALTER TABLE organization_bank_accounts RENAME COLUMN chip_bank_holder_name TO gateway_bank_holder_name;
ALTER TABLE send_budget_requests RENAME COLUMN chip_send_limit_id TO gateway_budget_request_id;

ALTER TYPE refund_reason RENAME VALUE 'chip_dashboard' TO 'gateway_dashboard';

ALTER INDEX uq_checkout_attempts_chip_purchase RENAME TO uq_checkout_attempts_gateway_transaction;
ALTER INDEX uq_payouts_chip_send_instruction RENAME TO uq_payouts_gateway_payout;
ALTER INDEX uq_send_budget_requests_chip_send_limit RENAME TO uq_send_budget_requests_gateway_budget_request;
ALTER TABLE chargebacks RENAME CONSTRAINT uq_chargebacks_chip_payment_id TO uq_chargebacks_gateway_chargeback_id;
ALTER TABLE chargebacks RENAME CONSTRAINT uq_chargebacks_reversal_chip_payment_id TO uq_chargebacks_gateway_reversal_id;

-- ---- payments ---------------------------------------------------------------

CREATE OR REPLACE FUNCTION start_checkout(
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

-- ---- refunds ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION attach_checkout_refund()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_checkout_id uuid;
BEGIN
  SELECT c.id INTO v_checkout_id
  FROM payments p
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
  WHERE p.id = NEW.payment_id
  FOR NO KEY UPDATE OF c;

  SELECT cr.id INTO NEW.checkout_refund_id
  FROM checkout_refunds cr
  WHERE cr.checkout_attempt_id = v_checkout_id
    AND cr.last_fired_at IS NULL
    AND cr.failed_at IS NULL
    AND cr.processed_at IS NULL
    AND cr.gateway_refund_id IS NULL
  ORDER BY cr.id
  LIMIT 1
  FOR UPDATE;

  IF NEW.checkout_refund_id IS NULL AND v_checkout_id IS NOT NULL THEN
    INSERT INTO checkout_refunds (checkout_attempt_id, created_at)
    VALUES (v_checkout_id, NEW.created_at)
    RETURNING id INTO NEW.checkout_refund_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  checkout_refund_id integer,
  tournament_id      uuid,
  created_at         timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cr.id, t.id, cr.created_at
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
   AND a.status = 'paid'
   AND a.gateway_transaction_id IS NOT NULL
  JOIN tournaments t ON t.id = a.tournament_id
  WHERE cr.processed_at IS NULL
    AND cr.gateway_refund_id IS NULL
    AND cr.last_fired_at IS NULL
    AND cr.created_at <= now() - p_min_age
    AND EXISTS (
      SELECT 1 FROM refunds rf
      WHERE rf.checkout_refund_id = cr.id
        AND (t.status = 'cancelled' OR rf.reason IN ('tournament_rescheduled', 'duplicate_payment', 'overcharged'))
        AND NOT is_payment_charged_back(rf.payment_id)
    )
  ORDER BY cr.created_at, cr.id
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION claim_refund_fire(
  p_checkout_refund_id integer,
  p_min_age            interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund       checkout_refunds;
  v_attempt      checkout_attempts;
  v_amount       integer;
  v_charged_back integer[];
  v_parked_id    integer;
  v_refunded     integer;
BEGIN
  SELECT * INTO v_refund FROM checkout_refunds WHERE id = p_checkout_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_refund.processed_at IS NOT NULL OR v_refund.gateway_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_refund.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT SUM(rf.amount_cents) FILTER (WHERE NOT x.charged_back),
         array_agg(rf.id) FILTER (WHERE x.charged_back)
  INTO v_amount, v_charged_back
  FROM refunds rf
  CROSS JOIN LATERAL (SELECT is_payment_charged_back(rf.payment_id) AS charged_back) x
  WHERE rf.checkout_refund_id = v_refund.id;

  IF v_amount IS NULL THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', CASE WHEN v_charged_back IS NULL THEN 'not_found' ELSE 'charged_back' END
    );
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE id = v_refund.checkout_attempt_id;
  IF v_attempt.status IS DISTINCT FROM 'paid' OR v_attempt.gateway_transaction_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  IF v_charged_back IS NOT NULL THEN
    INSERT INTO checkout_refunds (checkout_attempt_id, created_at)
    VALUES (v_refund.checkout_attempt_id, v_refund.created_at)
    RETURNING id INTO v_parked_id;
    UPDATE refunds SET checkout_refund_id = v_parked_id WHERE id = ANY (v_charged_back);
  END IF;

  SELECT COALESCE(-SUM(l.amount_cents), 0)::integer INTO v_refunded
  FROM ledger l
  JOIN payments p ON p.id = l.payment_id
  WHERE l.type = 'refund'
    AND p.checkout_attempt_id = v_attempt.id;

  UPDATE checkout_refunds SET last_fired_at = now() WHERE id = v_refund.id;

  RETURN jsonb_build_object(
    'claimed',                   true,
    'original_gateway_transaction_id', v_attempt.gateway_transaction_id,
    'refund_amount_cents',       v_amount,
    'purchase_total_cents',      v_attempt.total_gross_cents,
    'already_refunded_cents',    v_refunded
  );
END;
$$;

DROP FUNCTION list_stuck_refunds(interval);
CREATE OR REPLACE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  checkout_refund_id        integer,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  player_names              text[],
  amount_cents              integer,
  created_at                timestamptz,
  last_fired_at             timestamptz,
  failed_at                 timestamptz,
  original_gateway_transaction_id varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cr.id, t.id, t.name,
         NULLIF(btrim(concat_ws(' ', pl.first_name, pl.last_name)), ''),
         u.email,
         owed.player_names, owed.amount_cents, cr.created_at, cr.last_fired_at, cr.failed_at,
         CASE WHEN a.status = 'paid' THEN a.gateway_transaction_id END
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
  JOIN tournaments t       ON t.id = a.tournament_id
  CROSS JOIN LATERAL (
    SELECT array_agg(COALESCE(NULLIF(btrim(concat_ws(' ', rp.first_name, rp.last_name)), ''), 'Unknown player')
                     ORDER BY rf.payment_id, rf.id) AS player_names,
           SUM(rf.amount_cents)::integer AS amount_cents
    FROM refunds rf
    JOIN registrations r  ON r.id = rf.registration_id
    LEFT JOIN players rp  ON rp.id = r.player_id
    WHERE rf.checkout_refund_id = cr.id
      AND NOT is_payment_charged_back(rf.payment_id)
  ) owed
  LEFT JOIN users u        ON u.id = a.payer_user_id
  LEFT JOIN players pl     ON pl.user_id = a.payer_user_id
  WHERE cr.processed_at IS NULL
    AND cr.gateway_refund_id IS NULL
    AND refund_fire_due(cr.last_fired_at, p_min_age)
    AND (cr.last_fired_at IS NOT NULL OR cr.created_at <= now() - p_min_age)
    AND owed.amount_cents IS NOT NULL
  ORDER BY cr.created_at, cr.id;
$$;

REVOKE EXECUTE ON FUNCTION list_stuck_refunds(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_stuck_refunds(interval) TO service_role;

DROP FUNCTION settle_refund(integer, varchar, boolean, integer);
CREATE OR REPLACE FUNCTION settle_refund(
  p_checkout_refund_id integer,
  p_gateway_refund_id  varchar(255),
  p_paid               boolean,
  p_gateway_fee_cents  integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund checkout_refunds;
  v_now    timestamptz := now();
  v_line   refunds;
BEGIN
  SELECT * INTO v_refund FROM checkout_refunds WHERE id = p_checkout_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout refund % not found', p_checkout_refund_id USING ERRCODE = 'P0002';
  END IF;

  IF v_refund.processed_at IS NOT NULL THEN
    IF p_paid AND p_gateway_fee_cents > 0 THEN
      PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_refund_id => v_refund.id);
    END IF;
    RETURN jsonb_build_object(
      'checkout_refund_id', v_refund.id,
      'already_processed',  true,
      'settled',            true,
      'newly_settled',      false,
      'newly_failed',       false
    );
  END IF;

  IF p_paid THEN
    FOR v_line IN SELECT * FROM refunds WHERE checkout_refund_id = v_refund.id ORDER BY id LOOP
      INSERT INTO ledger (type, amount_cents, platform_fee_cents, currency, tournament_id, organization_id, payment_id, refund_id, created_at)
      SELECT 'refund', -v_line.amount_cents, -returned_commission(p.id, v_line.amount_cents),
             c.currency, p.tournament_id, t.organization_id, p.id, v_line.id, v_now
      FROM payments p
      JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
      JOIN tournaments t       ON t.id = p.tournament_id
      WHERE p.id = v_line.payment_id;
    END LOOP;

    UPDATE checkout_refunds
    SET gateway_refund_id = p_gateway_refund_id,
        processed_at      = v_now
    WHERE id = v_refund.id;
    PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_refund_id => v_refund.id);
  ELSE
    UPDATE checkout_refunds
    SET gateway_refund_id = COALESCE(p_gateway_refund_id, gateway_refund_id),
        failed_at         = COALESCE(failed_at, v_now)
    WHERE id = v_refund.id;
  END IF;

  RETURN jsonb_build_object(
    'checkout_refund_id', v_refund.id,
    'already_processed',  false,
    'settled',            p_paid,
    'newly_settled',      p_paid,
    'newly_failed',       NOT p_paid AND v_refund.failed_at IS NULL
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean, integer) TO service_role;

DROP FUNCTION record_out_of_band_refund(varchar, varchar, integer, integer);
CREATE OR REPLACE FUNCTION record_out_of_band_refund(
  p_gateway_transaction_id varchar(255),
  p_gateway_refund_id      varchar(255),
  p_amount_cents           integer,
  p_gateway_fee_cents      integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_targets    bigint[];
  v_all        bigint[];
  v_one        bigint;
  v_remaining  bigint;
  v_refund_id  integer;
  v_parent_id  integer;
  v_refund_ids integer[] := '{}';
  v_regs       uuid[] := '{}';
  v_line       payments;
  v_partial    boolean := false;
BEGIN
  IF p_gateway_refund_id IS NULL OR btrim(p_gateway_refund_id) = '' THEN
    RAISE EXCEPTION 'a refund id is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE gateway_transaction_id = p_gateway_transaction_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  SELECT id INTO v_parent_id FROM checkout_refunds WHERE gateway_refund_id = p_gateway_refund_id;
  IF FOUND THEN
    IF p_gateway_fee_cents > 0 THEN
      PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_refund_id => v_parent_id);
    END IF;
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded', 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, refundable_cents(p.id) AS left_cents
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND refundable_cents(p.id) > 0
    )
    SELECT COALESCE(SUM(l.left_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.left_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
    FROM lines l;
  END IF;

  IF p_amount_cents IS NOT NULL AND v_remaining > 0 AND p_amount_cents = v_remaining THEN
    v_targets := v_all;
  ELSIF v_one IS NOT NULL THEN
    v_targets := ARRAY[v_one];
  ELSIF p_amount_cents > 0 AND p_amount_cents < v_remaining
        AND (SELECT count(*) FROM payments
             WHERE checkout_attempt_id = v_attempt.id AND gross_amount_cents > 0) = 1 THEN
    v_targets := v_all;
    v_partial := true;
  END IF;

  IF v_targets IS NULL THEN
    RETURN jsonb_build_object(
      'recorded',         false,
      'reason',           'unmatched',
      'tournament_id',    v_attempt.tournament_id,
      'refundable_cents', COALESCE(v_remaining, 0)
    );
  END IF;

  INSERT INTO checkout_refunds (checkout_attempt_id) VALUES (v_attempt.id) RETURNING id INTO v_parent_id;

  FOR v_line IN SELECT * FROM payments WHERE id = ANY (v_targets) ORDER BY id LOOP
    INSERT INTO refunds (registration_id, payment_id, amount_cents, reason, checkout_refund_id)
    VALUES (v_line.registration_id, v_line.id, CASE WHEN v_partial THEN p_amount_cents END, 'gateway_dashboard', v_parent_id)
    RETURNING id INTO v_refund_id;

    v_refund_ids := v_refund_ids || v_refund_id;
    v_regs := v_regs || v_line.registration_id;
  END LOOP;

  PERFORM settle_refund(v_parent_id, p_gateway_refund_id, true, p_gateway_fee_cents);

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_regs),
    'amount_cents',     p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer, integer) TO service_role;

-- ---- chargebacks ------------------------------------------------------------

DROP FUNCTION record_chargeback(varchar, varchar, integer, varchar);
CREATE OR REPLACE FUNCTION record_chargeback(
  p_gateway_chargeback_id  varchar(255),
  p_gateway_transaction_id varchar(255),
  p_amount_cents           integer,
  p_payment_method         varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_org_id     uuid;
  v_existing   integer;
  v_cb_id      integer;
  v_remaining  bigint;
  v_all        bigint[];
  v_one        bigint;
  v_targets    bigint[];
  v_left       jsonb;
  v_booked     integer := 0;
  v_loss       integer := 0;
  v_regs       uuid[] := '{}';
  v_shortfall  integer := 0;
BEGIN
  IF p_gateway_chargeback_id IS NULL OR btrim(p_gateway_chargeback_id) = '' THEN
    RAISE EXCEPTION 'a chargeback id is required' USING ERRCODE = '22023';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'a positive chargeback amount is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE gateway_transaction_id = p_gateway_transaction_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  SELECT id INTO v_existing FROM chargebacks WHERE gateway_chargeback_id = p_gateway_chargeback_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_existing, 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  INSERT INTO chargebacks (
    gateway_chargeback_id, gateway_transaction_id, tournament_id, checkout_attempt_id, amount_cents, payment_method
  ) VALUES (
    p_gateway_chargeback_id, p_gateway_transaction_id, v_attempt.tournament_id, v_attempt.id, p_amount_cents, p_payment_method
  ) RETURNING id INTO v_cb_id;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, held.left_cents
      FROM payments p
      CROSS JOIN LATERAL (
        SELECT p.gross_amount_cents - COALESCE(SUM(rf.amount_cents), 0)::integer AS left_cents
        FROM refunds rf
        JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
        WHERE rf.payment_id = p.id
          AND (cr.processed_at IS NOT NULL
               OR cr.gateway_refund_id IS NOT NULL
               OR (cr.last_fired_at IS NOT NULL
                   AND (cr.failed_at IS NULL OR cr.failed_at < cr.last_fired_at)))
      ) held
      WHERE p.checkout_attempt_id = v_attempt.id
        AND held.left_cents > 0
        AND NOT EXISTS (
          SELECT 1 FROM ledger c
          WHERE c.type = 'chargeback'
            AND c.payment_id = p.id
            AND NOT EXISTS (
              SELECT 1 FROM ledger rv
              WHERE rv.type = 'chargeback_reversal'
                AND rv.chargeback_id = c.chargeback_id
                AND rv.payment_id = c.payment_id
            )
        )
    )
    SELECT COALESCE(SUM(l.left_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.left_cents = p_amount_cents))[1],
           jsonb_object_agg(l.id, l.left_cents)
    INTO v_remaining, v_all, v_one, v_left
    FROM lines l;

    IF v_remaining > 0 AND p_amount_cents = v_remaining THEN
      v_targets := v_all;
    ELSIF v_one IS NOT NULL THEN
      v_targets := ARRAY[v_one];
    END IF;

    IF v_targets IS NOT NULL THEN
      INSERT INTO ledger (type, amount_cents, platform_fee_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
      SELECT 'chargeback', -held.left_cents, -returned_commission(p.id, held.left_cents), v_attempt.currency,
             v_attempt.tournament_id, v_org_id, p.id, v_cb_id
      FROM payments p
      CROSS JOIN LATERAL (SELECT (v_left->>(p.id::text))::integer AS left_cents) held
      WHERE p.id = ANY (v_targets)
      ORDER BY p.id;

      SELECT COALESCE(-SUM(l.amount_cents), 0), COALESCE(SUM(l.platform_fee_cents - l.amount_cents), 0),
             array_agg(p.registration_id ORDER BY p.id)
      INTO v_booked, v_loss, v_regs
      FROM ledger l
      JOIN payments p ON p.id = l.payment_id
      WHERE l.chargeback_id = v_cb_id AND l.type = 'chargeback';
    END IF;
  END IF;

  SELECT GREATEST(0, -COALESCE(SUM(s.net_payout_cents), 0))::integer INTO v_shortfall
  FROM tournament_payout_summary s
  WHERE s.tournament_id = v_attempt.tournament_id;

  RETURN jsonb_build_object(
    'recorded',             true,
    'chargeback_id',        v_cb_id,
    'tournament_id',        v_attempt.tournament_id,
    'booked_cents',         v_booked,
    'organizer_loss_cents', v_loss,
    'registration_ids',     to_jsonb(COALESCE(v_regs, '{}')),
    'shortfall_cents',      COALESCE(v_shortfall, 0)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_chargeback(varchar, varchar, integer, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_chargeback(varchar, varchar, integer, varchar) TO service_role;

DROP FUNCTION record_chargeback_reversal(varchar, varchar);
CREATE OR REPLACE FUNCTION record_chargeback_reversal(
  p_gateway_reversal_id    varchar(255),
  p_gateway_transaction_id varchar(255)
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id       integer;
  v_cb       chargebacks;
  v_restored integer;
  v_by_hand  integer;
BEGIN
  SELECT id INTO v_id FROM chargebacks
  WHERE gateway_chargeback_id = p_gateway_reversal_id OR gateway_reversal_id = p_gateway_reversal_id;

  IF v_id IS NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END INTO v_id
    FROM chargebacks
    WHERE gateway_transaction_id = p_gateway_transaction_id AND status <> 'reversed';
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
  SET status              = 'reversed',
      resolved_at         = now(),
      resolved_by         = NULL,
      gateway_reversal_id = CASE
        WHEN p_gateway_reversal_id IS DISTINCT FROM gateway_chargeback_id THEN p_gateway_reversal_id
      END
  WHERE id = v_cb.id;

  WITH restored AS (
    INSERT INTO ledger (type, amount_cents, platform_fee_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
    SELECT 'chargeback_reversal', -c.amount_cents, -c.platform_fee_cents, c.currency, c.tournament_id, c.organization_id,
           c.payment_id, c.chargeback_id
    FROM ledger c
    WHERE c.type = 'chargeback' AND c.chargeback_id = v_cb.id
    ORDER BY c.id
    ON CONFLICT DO NOTHING
    RETURNING amount_cents
  )
  SELECT COALESCE(SUM(amount_cents), 0)::integer INTO v_restored FROM restored;

  SELECT COALESCE(SUM(refundable_cents(p.id)), 0)::integer INTO v_by_hand
  FROM ledger l
  JOIN payments p      ON p.id = l.payment_id
  JOIN registrations r ON r.current_payment_id = p.id AND r.status = 'confirmed'
  JOIN tournaments t   ON t.id = r.tournament_id AND t.status = 'cancelled'
  WHERE l.type = 'chargeback_reversal'
    AND l.chargeback_id = v_cb.id;

  RETURN jsonb_build_object(
    'recorded',       true,
    'chargeback_id',  v_cb.id,
    'tournament_id',  v_cb.tournament_id,
    'restored_cents', v_restored,
    'refund_by_hand_cents', v_by_hand
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_chargeback_reversal(varchar, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_chargeback_reversal(varchar, varchar) TO service_role;

-- ---- payouts and bank accounts ----------------------------------------------

CREATE OR REPLACE FUNCTION payout_recipient_problem(p_org_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM organizations
    WHERE id = p_org_id AND deleted_at IS NULL AND approved_at IS NOT NULL
  ) THEN
    RETURN 'organization_not_approved';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM organizer_agreement_acceptances a
    WHERE a.organization_id = p_org_id
      AND a.version = current_organizer_agreement_version()
  ) THEN
    RETURN 'agreement_not_current';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM organization_bank_accounts b
    WHERE b.organization_id = p_org_id
      AND b.is_active
      AND b.status = 'verified'
      AND b.gateway_bank_account_id IS NOT NULL
  ) THEN
    RETURN 'bank_account_not_verified';
  END IF;

  RETURN NULL;
END;
$$;

DROP FUNCTION settle_payout(uuid, bigint, boolean, integer, text, text);
CREATE OR REPLACE FUNCTION settle_payout(
  p_payout_id         uuid,
  p_gateway_payout_id bigint,
  p_paid              boolean,
  p_amount_cents      integer DEFAULT NULL,
  p_receipt_url       text DEFAULT NULL,
  p_failure_reason    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout      payouts;
  v_org_id      uuid;
  v_instruction bigint;
  v_settled     integer;
  v_over_payout boolean := false;
  v_late        boolean := false;
  v_retry       payouts;
  v_retry_id    uuid;
  v_retry_was   payout_status;
BEGIN
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout % not found', p_payout_id USING ERRCODE = 'P0002';
  END IF;

  IF v_payout.processed_at IS NOT NULL THEN
    IF NOT (p_paid AND v_payout.status = 'failed') THEN
      RETURN jsonb_build_object(
        'payout_id',         v_payout.id,
        'tournament_id',     v_payout.tournament_id,
        'already_processed', true,
        'settled',           true,
        'paid',              v_payout.status = 'paid',
        'paid_after_failed', false
      );
    END IF;

    v_late := true;
    v_retry_id := v_payout.superseded_by;
    IF v_retry_id IS NOT NULL THEN
      -- A retry that failed may have been retried too: the last one counts.
      WHILE v_retry_id IS NOT NULL LOOP
        SELECT * INTO v_retry FROM payouts WHERE id = v_retry_id FOR UPDATE;
        EXIT WHEN v_retry.status <> 'failed';
        v_retry_id := v_retry.superseded_by;
      END LOOP;
      v_retry_was := v_retry.status;
      IF v_retry.status = 'pending' THEN
        UPDATE payouts
        SET status         = 'failed',
            failure_reason = 'superseded_by_late_paid',
            processed_at   = now()
        WHERE id = v_retry.id;
      END IF;
    END IF;
  END IF;

  v_instruction := COALESCE(p_gateway_payout_id, v_payout.gateway_payout_id);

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

    SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_payout.tournament_id;
    INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, payout_id)
    VALUES ('payout', -v_settled, v_payout.tournament_id, v_org_id, p_payout_id);
    PERFORM record_gateway_fee(NULL, p_payout_id => p_payout_id);

    UPDATE payouts
    SET status              = 'paid',
        gateway_payout_id   = v_instruction,
        gateway_receipt_url = COALESCE(p_receipt_url, gateway_receipt_url),
        failure_reason      = NULL,
        processed_at        = now(),
        -- A retry stopped above no longer holds the slot; this payout does.
        superseded_by            = CASE WHEN v_retry_was = 'pending' THEN NULL ELSE superseded_by END
    WHERE id = p_payout_id;
  ELSE
    UPDATE payouts
    SET status            = 'failed',
        gateway_payout_id = v_instruction,
        failure_reason    = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
        processed_at      = now()
    WHERE id = p_payout_id;
  END IF;

  RETURN jsonb_build_object(
    'payout_id',         v_payout.id,
    'tournament_id',     v_payout.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_payout',       v_over_payout,
    'paid_after_failed', v_late,
    'retry_payout_id',   v_retry.id,
    'retry_status',      v_retry_was
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_payout(uuid, bigint, boolean, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_payout(uuid, bigint, boolean, integer, text, text) TO service_role;

DROP FUNCTION record_bank_account_registration(uuid, bigint);
CREATE OR REPLACE FUNCTION record_bank_account_registration(
  p_bank_account_id         uuid,
  p_gateway_bank_account_id bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE organization_bank_accounts
  SET gateway_bank_account_id = p_gateway_bank_account_id
  WHERE id = p_bank_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM record_gateway_fee(NULL, p_organization_bank_account_id => p_bank_account_id,
                             p_gateway_bank_account_id => p_gateway_bank_account_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION record_bank_account_registration(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_bank_account_registration(uuid, bigint) TO service_role;

DROP FUNCTION settle_bank_account_verification(uuid, bigint, boolean, text, text, boolean);
CREATE OR REPLACE FUNCTION settle_bank_account_verification(
  p_bank_account_id         uuid,
  p_gateway_bank_account_id bigint,
  p_verified                boolean,
  p_reason                  text    DEFAULT NULL,
  p_bank_holder_name        text    DEFAULT NULL,
  p_name_matched            boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_default_reason CONSTANT text := 'The bank could not verify these account details.';
  v_row        organization_bank_accounts;
  v_new_name   varchar(255) := left(NULLIF(btrim(p_bank_holder_name), ''), 255);
  v_reason     text := COALESCE(NULLIF(btrim(p_reason), ''), c_default_reason);
  v_new_status bank_account_status;
BEGIN
  SELECT * INTO v_row
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND OR NOT v_row.is_active THEN
    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'organization_id',   v_row.organization_id,
      'already_processed', true,
      'verified',          v_row.status IS NOT DISTINCT FROM 'verified',
      'status',            v_row.status,
      'is_active',         false
    );
  END IF;

  IF NOT (
    v_row.status = 'pending'
    OR (v_row.status = 'name_mismatch' AND v_row.gateway_bank_holder_name IS NULL
        AND v_row.reviewed_at IS NULL AND p_verified AND v_new_name IS NOT NULL)
  ) THEN
    IF v_row.gateway_bank_holder_name IS NULL AND v_new_name IS NOT NULL THEN
      UPDATE organization_bank_accounts
        SET gateway_bank_holder_name = v_new_name
        WHERE id = p_bank_account_id;
    END IF;

    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'organization_id',   v_row.organization_id,
      'already_processed', true,
      'verified',          v_row.status = 'verified',
      'status',            v_row.status,
      'is_active',         true
    );
  END IF;

  v_new_status := CASE
    WHEN NOT p_verified THEN 'rejected'
    WHEN p_name_matched THEN 'verified'
    ELSE 'name_mismatch'
  END::bank_account_status;

  UPDATE organization_bank_accounts
    SET status                   = v_new_status,
        checked_at               = now(),
        rejection_reason         = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
        gateway_bank_holder_name = COALESCE(v_new_name, gateway_bank_holder_name),
        gateway_bank_account_id  = COALESCE(p_gateway_bank_account_id, gateway_bank_account_id)
    WHERE id = p_bank_account_id;

  IF p_gateway_bank_account_id <> v_row.gateway_bank_account_id
     OR (p_gateway_bank_account_id IS NOT NULL AND v_row.gateway_bank_account_id IS NULL) THEN
    PERFORM record_gateway_fee(NULL, p_organization_bank_account_id => p_bank_account_id,
                               p_gateway_bank_account_id => p_gateway_bank_account_id);
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'organization_id',   v_row.organization_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         true
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_bank_account_verification(uuid, bigint, boolean, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_bank_account_verification(uuid, bigint, boolean, text, text, boolean) TO service_role;

-- ---- audit history ----------------------------------------------------------

CREATE OR REPLACE FUNCTION purge_account_audit_logs(p_user_id uuid)
RETURNS TABLE (rows_deleted integer, rows_anonymised integer, changed_by_cleared integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_keep_checkout constant text[] := ARRAY[
    'id', 'tournament_id', 'payer_user_id', 'status', 'total_gross_cents', 'currency',
    'gateway_transaction_id', 'chip_purchase_id', 'payment_method', 'due_at', 'paid_at', 'created_at'
  ];
  c_money constant text[] := ARRAY[
    'chargebacks', 'checkout_attempts', 'checkout_refunds', 'commission_rates', 'early_payout_requests',
    'organization_bank_accounts', 'organization_pricing_plans', 'payments', 'payouts',
    'refunds', 'registrations', 'tournament_cancellation_requests', 'tournament_details',
    'tournament_entry_fees', 'tournament_prizes', 'tournament_reschedule_requests',
    'tournament_reschedule_responses', 'tournaments'
  ];
  v_mailboxes text[];
  v_players   text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM players WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users or players row, or set deleted_at, before purging its audit history.';
  END IF;

  -- Every mailbox the account has had, while the users snapshots still say.
  SELECT array_agg(DISTINCT canonical_email(e.email)) INTO v_mailboxes
  FROM (
    SELECT a.old_data ->> 'email' AS email
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT a.new_data ->> 'email'
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT u.email FROM users u WHERE u.id = p_user_id
  ) e
  WHERE e.email IS NOT NULL;

  -- The player rows the account held, found through the snapshots: the row
  -- itself is gone with the account. For a dependent, the player is
  -- p_user_id itself.
  SELECT COALESCE(array_agg(DISTINCT a.record_id), '{}') INTO v_players
  FROM audit_logs a
  WHERE a.table_name = 'players'
    AND (   a.record_id = p_user_id::text
         OR p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id'));

  DELETE FROM audit_logs a
  WHERE (a.table_name IN ('users', 'user_global_roles', 'organization_staff')
         AND a.record_id = p_user_id::text)
     OR (a.table_name IN ('players', 'player_details', 'player_national_rating_ids', 'oku_verifications')
         AND a.record_id = ANY (v_players))
     OR (a.table_name IN ('guardianships', 'account_handover')
         AND (   p_user_id::text IN (a.old_data ->> 'guardian_user_id', a.new_data ->> 'guardian_user_id',
                                     a.old_data ->> 'auth_user_id', a.new_data ->> 'auth_user_id')
              OR a.old_data ->> 'dependent_player_id' = ANY (v_players)
              OR a.new_data ->> 'dependent_player_id' = ANY (v_players)))
     OR (a.table_name = 'helper_invitations'
         AND (   p_user_id::text IN (a.old_data ->> 'player_user_id', a.new_data ->> 'player_user_id')
              OR canonical_email(COALESCE(a.new_data, a.old_data) ->> 'target_email') = ANY (v_mailboxes)))
     OR (a.table_name = 'profile_claim_requests'
         AND (   p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id')
              OR a.old_data ->> 'player_id' = ANY (v_players)
              OR a.new_data ->> 'player_id' = ANY (v_players)))
     OR (a.table_name = 'organization_invitations'
         AND canonical_email(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_mailboxes))
     OR (a.table_name = 'registrations'
         AND (   a.old_data ->> 'player_id' = ANY (v_players)
              OR a.new_data ->> 'player_id' = ANY (v_players))
         AND NOT registration_was_paid(a.record_id::uuid));
  GET DIAGNOSTICS rows_deleted = ROW_COUNT;

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_checkout),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_checkout)
  WHERE a.table_name = 'checkout_attempts'
    AND p_user_id::text IN (a.old_data ->> 'payer_user_id', a.new_data ->> 'payer_user_id')
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_checkout)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_checkout));
  GET DIAGNOSTICS rows_anonymised = ROW_COUNT;

  UPDATE audit_logs a
  SET changed_by = NULL
  WHERE a.changed_by = p_user_id
    AND a.table_name <> ALL (c_money);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$$;
