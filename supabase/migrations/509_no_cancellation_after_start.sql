-- =============================================================================
-- 509 — A tournament that has started can't be cancelled (#1186)
--
-- An organizer can only ask before the start, but a request left waiting could
-- still be approved afterwards, even once the tournament had been played, and
-- every player was refunded. Approving is now refused from midnight of the
-- first day, in the tournament's time zone (P0001, CANCELLATION_NOT_ALLOWED:
-- tournament_started), as it already is for new dates. Rejecting still works.
-- The rest of the function is unchanged (423_refunds_functions.sql).
-- =============================================================================

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION review_tournament_cancellation(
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
      SELECT COALESCE(SUM(p.gross_amount_cents), 0) INTO v_refunds_due
      FROM registrations r
      JOIN payments p          ON p.id = r.current_payment_id
      JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
      WHERE r.tournament_id = v_request.tournament_id
        AND r.status = 'confirmed'
        AND c.status = 'paid'
        AND NOT is_payment_charged_back(p.id)
        AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.payment_id = p.id);

      -- A refund already waiting is still owed from the same money. One can
      -- wait after a payout when a dispute closed as lost is reversed.
      SELECT v_refunds_due + COALESCE(SUM(p.gross_amount_cents), 0) INTO v_refunds_due
      FROM refunds f
      JOIN payments p ON p.id = f.payment_id
      WHERE p.tournament_id = v_request.tournament_id
        AND f.processed_at IS NULL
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
      AND p.gross_amount_cents > 0
      AND NOT is_payment_charged_back(p.id)
    ON CONFLICT (payment_id) DO NOTHING;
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
