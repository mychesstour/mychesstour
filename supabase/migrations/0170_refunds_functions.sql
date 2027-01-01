-- =============================================================================
-- refunds: functions (#1114)
-- review_tournament_cancellation reads ledger and payouts (#1118, #1119);
-- PL/pgSQL resolves them when it runs.
-- =============================================================================

-- A platform admin approves or rejects an organizer's request to cancel a
-- published tournament. Approve: the request is approved, the tournament
-- becomes cancelled, and a refund is queued for every confirmed registration
-- whose current line is on a paid checkout attempt, pinned to that line
-- and for what is left of it to refund, all in one transaction, so the refund to-do list is durable the instant
-- the cancellation commits. Reject: the request is rejected with a note
-- (required) and the tournament stays published. The CHIP refunds are fired
-- afterwards by the app and booked by settle_refund.
--
-- Approve is refused (P0001, CANCELLATION_NOT_ALLOWED: tournament_started) from
-- midnight of the first day, in the tournament's time zone (#1186); rejecting
-- still works. It is also refused (P0001, CANCELLATION_BLOCKED_BY_PAYOUT) while a payout
-- is being sent, or once money has been paid out and what the platform
-- still holds for the tournament (its ledger entries, CHIP's fees left out)
-- can't cover the refunds, those already waiting included: the organizer
-- must pay the shortfall back first (record_payout_adjustment). Locking the tournament serialises this with
-- the payout paths.
CREATE FUNCTION review_tournament_cancellation(
  p_request_id  integer,
  p_reviewer_id uuid,
  p_action      text,
  p_review_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request     tournament_cancellation_requests;
  v_new_status  approval_status;
  v_reviewed_at timestamptz := now();
  v_note        text := NULLIF(btrim(p_review_note), '');
  v_paid_out    bigint;
  v_refunds_due bigint;
  v_held        bigint;
  v_started     boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'a review note is required to reject' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_global_permission(p_reviewer_id, 'platform.tournament_cancellation.review');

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

  IF p_action = 'approve' THEN
    SELECT (start_date::timestamp AT TIME ZONE timezone) <= v_reviewed_at INTO v_started
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;
    IF v_started THEN
      RAISE EXCEPTION 'CANCELLATION_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM payouts po
      WHERE po.tournament_id = v_request.tournament_id AND po.status = 'processing'
    ) THEN
      RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(-SUM(l.amount_cents), 0) INTO v_paid_out
    FROM ledger l
    WHERE l.tournament_id = v_request.tournament_id
      AND l.type = 'payout';

    IF v_paid_out > 0 THEN
      SELECT COALESCE(SUM(refundable_cents(p.id)), 0) INTO v_refunds_due
      FROM registrations r
      JOIN payments p          ON p.id = r.current_payment_id
      JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
      WHERE r.tournament_id = v_request.tournament_id
        AND r.status = 'confirmed'
        AND c.status = 'paid'
        AND NOT is_payment_charged_back(p.id);

      -- A refund already waiting is still owed from the same money. One can
      -- wait after a payout when a dispute closed as lost is reversed.
      SELECT v_refunds_due + COALESCE(SUM(f.amount_cents), 0) INTO v_refunds_due
      FROM refunds f
      JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
      JOIN payments p ON p.id = f.payment_id
      WHERE p.tournament_id = v_request.tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(p.id);

      SELECT COALESCE(SUM(l.amount_cents), 0) INTO v_held
      FROM ledger l
      WHERE l.tournament_id = v_request.tournament_id
        AND l.type <> 'gateway_fee';

      IF v_refunds_due > v_held THEN
        RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: % cents paid out, % cents short of the refunds',
          v_paid_out, v_refunds_due - v_held
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  v_new_status := CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  UPDATE tournament_cancellation_requests
  SET status      = v_new_status,
      reviewed_by = p_reviewer_id,
      reviewed_at = v_reviewed_at,
      review_note = v_note
  WHERE id = p_request_id;

  IF p_action = 'approve' THEN
    UPDATE tournaments
    SET status = 'cancelled'
    WHERE id = v_request.tournament_id;

    INSERT INTO refunds (registration_id, payment_id, reason, created_at)
    SELECT r.id, p.id, 'tournament_cancelled', v_reviewed_at
    FROM registrations r
    JOIN payments p          ON p.id = r.current_payment_id
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE r.tournament_id = v_request.tournament_id
      AND r.status = 'confirmed'
      AND c.status = 'paid'
      AND refundable_cents(p.id) > 0
      AND NOT is_payment_charged_back(p.id);
  END IF;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', v_new_status,
    'reviewed_at', v_reviewed_at
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION review_tournament_cancellation(integer, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION review_tournament_cancellation(integer, uuid, text, text) TO service_role;

-- Whether an unsettled refund may be sent to CHIP again (#497). A refund
-- fired a moment ago and waiting on its webhook looks exactly like a stuck
-- one, so it is due only when it was never fired, or was fired at least
-- p_min_age ago. A reported failure does not shorten the wait: CHIP's
-- failure event is correlated by purchase only, so a late failure from an
-- earlier fire can't be told from one for the latest. Shared by
-- claim_refund_fire and list_stuck_refunds so they can't disagree.
CREATE FUNCTION refund_fire_due(
  p_last_fired_at timestamptz,
  p_min_age       interval
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_last_fired_at IS NULL
      OR p_last_fired_at <= now() - p_min_age;
$$;

-- trg_refunds_line: a refund only returns money that came in. Its line's
-- checkout attempt is paid and the line charged something, and the refund is
-- part of its own checkout's refund.
CREATE FUNCTION check_refund_line()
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
    AND c.status = 'paid'
    AND p.gross_amount_cents > 0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFUND_LINE_NOT_PAID: refund % is for line %, which is not a paid line with an amount', NEW.id, NEW.payment_id
      USING ERRCODE = '23514';
  END IF;

  IF v_checkout_id IS DISTINCT FROM (
    SELECT cr.checkout_attempt_id FROM checkout_refunds cr WHERE cr.id = NEW.checkout_refund_id
  ) THEN
    RAISE EXCEPTION 'REFUND_WRONG_CHECKOUT: refund % is part of checkout refund %, which is for another checkout', NEW.id, NEW.checkout_refund_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_refund_line() FROM PUBLIC, anon, authenticated;

-- What is left of a paid line to refund: what was paid, less every refund of
-- it, sent or not. 0 for a line that wasn't paid. It says nothing about a
-- chargeback; is_payment_charged_back does.
CREATE FUNCTION refundable_cents(p_payment_id bigint)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT p.gross_amount_cents - COALESCE((
             SELECT SUM(rf.amount_cents) FROM refunds rf WHERE rf.payment_id = p.id
           ), 0)
    FROM payments p
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE p.id = p_payment_id
      AND c.status = 'paid'
  ), 0)::integer;
$$;

REVOKE EXECUTE ON FUNCTION refundable_cents(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refundable_cents(bigint) TO service_role;

-- trg_refunds_amount: fills in a missing amount with what is left of the line,
-- skipping the refund when nothing is, and refuses more than that. The checkout
-- is locked first, as trg_refunds_attach does after it, so refunds of one
-- checkout are checked one at a time.
CREATE FUNCTION check_refund_amount()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_checkout checkout_attempts;
  v_gross    integer;
  v_left     integer;
BEGIN
  SELECT c.* INTO v_checkout
  FROM payments p
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
  WHERE p.id = NEW.payment_id AND p.registration_id = NEW.registration_id
  FOR NO KEY UPDATE OF c;
  IF NOT FOUND THEN
    -- Not this registration's line: the foreign key refuses it.
    NEW.amount_cents := COALESCE(NEW.amount_cents, 1);
    RETURN NEW;
  END IF;

  SELECT p.gross_amount_cents,
         p.gross_amount_cents - COALESCE((
           SELECT SUM(rf.amount_cents) FROM refunds rf
           WHERE rf.payment_id = p.id AND rf.id IS DISTINCT FROM NEW.id
         ), 0)
  INTO v_gross, v_left
  FROM payments p WHERE p.id = NEW.payment_id;

  IF v_checkout.status <> 'paid' OR v_gross = 0 THEN
    RAISE EXCEPTION 'REFUND_LINE_NOT_PAID: line % is not a paid line with an amount', NEW.payment_id
      USING ERRCODE = '23514';
  END IF;

  IF NEW.amount_cents IS NULL THEN
    IF v_left <= 0 THEN
      RETURN NULL;
    END IF;
    NEW.amount_cents := v_left;
  ELSIF NEW.amount_cents > v_left THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT: % cents asked for, % left of line %', NEW.amount_cents, v_left, NEW.payment_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_refund_amount() FROM PUBLIC, anon, authenticated;

-- trg_refunds_attach: a refund queued without a checkout_refund_id joins the
-- refund of its checkout that hasn't been sent yet, or opens one. So every
-- place that queues refunds groups them the same way. The checkout is locked
-- so two of its players' refunds, queued at once, can't open one each. A line
-- can have refunds in several checkout refunds.
CREATE FUNCTION attach_checkout_refund()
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

REVOKE EXECUTE ON FUNCTION attach_checkout_refund() FROM PUBLIC, anon, authenticated;
