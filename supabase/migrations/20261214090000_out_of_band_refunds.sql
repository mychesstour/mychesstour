-- =============================================================================
-- Refunds issued from the CHIP dashboard (#498)
--
-- A refund made by hand in CHIP's merchant portal, instead of through this app,
-- arrives as a signed payment.refunded webhook that matches no refunds row.
-- Until now the webhook acked it and logged, so real money left the merchant
-- account while the ledger still counted it as revenue
-- (tournament_payout_summary overstated what the organizer is owed).
--
-- Decision: reconcile it automatically, and tell the platform admins after.
-- The webhook is signed by CHIP, so it records money that really moved; it
-- can't move any itself. record_out_of_band_refund attaches it to the
-- purchase's registration line items, under the tournament lock:
--
--   * the line items still refundable are the purchase's paid registration
--     lines (each the registration's current payment) with no live refund;
--   * the refunded amount is the sum of all of them  → every one is refunded
--     (the whole purchase refunded at once);
--   * it is one line's amount                       → that line (the first by
--     creation, then id, when several have the same amount: the lines of one
--     purchase are usually created together, and the money is the same);
--   * anything else (a partial refund of a line, or a total we don't
--     recognise)                                    → nothing is booked, and
--     the caller alerts the admins with what was refunded. The ledger only
--     models whole-registration refunds.
--
-- Each attached line gets a refunds row with reason 'chip_dashboard' and no
-- requester, settled at once through settle_refund, which books the mirrored
-- type='refund' ledger row exactly as for a cancellation refund. Every refunds
-- row carries the CHIP refund id; the payments row of the first line carries it
-- as chip_transaction_id (idx_payments_chip_transaction is unique, so the
-- others carry none). A redelivered webhook finds the refunds row by its CHIP
-- refund id (findRefundForPurchase) and settle_refund does nothing, and this
-- function refuses an id it has already recorded.
--
-- The registration stays confirmed, as for a cancellation refund: the enum has
-- no 'refunded' value, and whether a refunded player keeps their seat is ops'
-- call, so the admin email says so.
-- =============================================================================

CREATE OR REPLACE FUNCTION record_out_of_band_refund(
  p_chip_purchase_id varchar(255),
  p_chip_refund_id   varchar(255),
  p_amount_cents     integer,
  p_payment_method   varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt      checkout_attempts;
  v_targets      uuid[];
  v_all          uuid[];
  v_one          uuid;
  v_remaining    bigint;
  v_refund_id    uuid;
  v_refund_ids   uuid[] := '{}';
  v_registration uuid;
  v_first        boolean := true;
BEGIN
  IF p_chip_refund_id IS NULL OR btrim(p_chip_refund_id) = '' THEN
    RAISE EXCEPTION 'a CHIP refund id is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM refunds WHERE chip_refund_id = p_chip_refund_id) THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded', 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  WITH lines AS (
    SELECT p.registration_id, p.gross_amount_cents, p.created_at, p.id
    FROM payments p
    JOIN registrations r ON r.id = p.registration_id AND r.current_payment_id = p.id
    WHERE p.checkout_attempt_id = v_attempt.id
      AND p.type = 'registration'
      AND p.status = 'paid'
      AND NOT EXISTS (
        SELECT 1 FROM refunds rf WHERE rf.registration_id = p.registration_id AND rf.status <> 'rejected'
      )
  )
  SELECT COALESCE(SUM(l.gross_amount_cents), 0),
         array_agg(l.registration_id ORDER BY l.created_at, l.id),
         (array_agg(l.registration_id ORDER BY l.created_at, l.id)
            FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
  FROM lines l;

  IF p_amount_cents IS NOT NULL AND v_remaining > 0 AND p_amount_cents = v_remaining THEN
    v_targets := v_all;
  ELSIF v_one IS NOT NULL THEN
    v_targets := ARRAY[v_one];
  END IF;

  IF v_targets IS NULL THEN
    RETURN jsonb_build_object(
      'recorded',        false,
      'reason',          'unmatched',
      'tournament_id',   v_attempt.tournament_id,
      'refundable_cents', v_remaining
    );
  END IF;

  FOREACH v_registration IN ARRAY v_targets LOOP
    INSERT INTO refunds (registration_id, refund_amount_cents, reason, status, requested_by, requested_at)
    SELECT r.id, p.gross_amount_cents, 'chip_dashboard', 'pending', NULL, now()
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = v_registration
    RETURNING id INTO v_refund_id;

    PERFORM settle_refund(
      v_refund_id,
      CASE WHEN v_first THEN p_chip_refund_id END,
      true,
      p_payment_method
    );
    UPDATE refunds SET chip_refund_id = p_chip_refund_id WHERE id = v_refund_id;

    v_refund_ids := v_refund_ids || v_refund_id;
    v_first := false;
  END LOOP;

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_targets),
    'amount_cents',     p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer, varchar) TO service_role;
