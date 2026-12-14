-- =============================================================================
-- Count organizer repayments as adjustment ledger rows (#991, from the second
-- #861 review).
--
-- payment_type 'adjustment' existed, but nothing wrote it and nothing read it,
-- so the "clear the shortfall with an adjustment row" step in
-- review_tournament_cancellation could never unblock an approval.
--
-- An adjustment is money the organizer paid back to the platform: a cancelled
-- tournament's payout they return so the refunds can go out, or a chargeback
-- shortfall they repay. It is booked against the organizing organization with
-- no registration, gross = net and no platform fee, and a positive amount
-- (chk_payment_adjustment_shape). manual_reference holds the bank or transfer
-- reference ops quote, set exactly on adjustment rows.
--
--   tournament_payout_summary  gains total_adjustment_cents (last, because a
--                              view can only gain columns at the end), and
--                              net_payout_cents adds it.
--   review_tournament_cancellation
--                              adds it to what the platform holds, and refuses
--                              only while the refunds are still short. Before,
--                              any paid payout refused, whatever had been
--                              recovered.
--   record_payout_adjustment   the one writer: server-only, platform admins
--                              only, audited with the admin as the actor.
-- =============================================================================

ALTER TABLE payments ADD COLUMN manual_reference text;

ALTER TABLE payments
  ADD CONSTRAINT chk_payment_manual_reference
    CHECK ((type = 'adjustment') = (manual_reference IS NOT NULL)),
  ADD CONSTRAINT chk_payment_manual_reference_not_blank
    CHECK (manual_reference IS NULL OR btrim(manual_reference) <> ''),
  ADD CONSTRAINT chk_payment_adjustment_shape
    CHECK (type <> 'adjustment' OR (
      registration_id IS NULL AND checkout_attempt_id IS NULL AND user_id IS NULL
      AND gross_amount_cents > 0 AND platform_fee_cents = 0
    ));

-- Spelled out: CREATE OR REPLACE VIEW resets reloptions, and RLS on the
-- payments it reads depends on security_invoker (004_rls.sql).
CREATE OR REPLACE VIEW tournament_payout_summary WITH (security_invoker = true) AS
WITH payment_totals AS (
  SELECT
    tournament_id,
    organization_id,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_registration_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS registration_fee_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_registration_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_refunded_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS refunded_fee_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_refunded_cents,
    SUM(CASE WHEN type = 'prize_funding' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_funding_cents,
    SUM(CASE WHEN type = 'player_prize' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prizes_cents,
    SUM(CASE WHEN type = 'organizer_payout' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_payouts_cents,
    SUM(CASE WHEN type = 'prize_return' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_returned_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN gross_amount_cents ELSE 0 END
    ) AS total_charged_back_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN platform_fee_cents ELSE 0 END
    ) AS charged_back_fee_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN net_amount_cents ELSE 0 END
    ) AS net_charged_back_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NULL
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_charged_back_cents,
    SUM(CASE WHEN type = 'adjustment' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_adjustment_cents
  FROM payments
  GROUP BY tournament_id, organization_id
)
SELECT
  tournament_id,
  organization_id,
  total_registration_cents,
  total_refunded_cents,
  total_prize_funding_cents,
  total_prizes_cents,
  total_payouts_cents,
  total_registration_cents - total_refunded_cents - total_charged_back_cents
    AS net_collected_cents,
  registration_fee_cents - refunded_fee_cents - charged_back_fee_cents
    AS effective_platform_fee_cents,
  net_registration_cents - net_refunded_cents - net_charged_back_cents
    AS net_revenue_cents,
  (net_registration_cents - net_refunded_cents - net_charged_back_cents)
    - total_payouts_cents + total_adjustment_cents AS net_payout_cents,
  total_prize_funding_cents - total_prize_charged_back_cents
    - total_prizes_cents - total_prize_returned_cents
    AS prize_pool_balance_cents,
  total_prize_returned_cents,
  total_charged_back_cents,
  total_prize_charged_back_cents,
  total_adjustment_cents
FROM payment_totals;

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
        rejection_reason = CASE WHEN p_action = 'reject' THEN p_rejection_reason ELSE NULL END
    WHERE id = p_request_id;

  IF p_action = 'approve' THEN
    UPDATE tournaments
      SET status = 'cancelled'
      WHERE id = v_request.tournament_id;

    -- Queue a full refund for every confirmed (paid) player. The amount is the
    -- gross the player actually paid, sourced from their current (paid)
    -- registration payment. pending_payment/failed/cancelled players never paid,
    -- and forfeited players explicitly get no refund — so they're excluded.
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

-- =============================================
-- RECORD A PAYOUT ADJUSTMENT (#991)
-- Books money an organizer paid back as a paid 'adjustment' ledger row on the
-- tournament, against its organizing organization. Server-only: the admin API
-- passes the signed-in admin as p_admin_id, who is the audit log's actor.
-- Errors:
--   ADJUSTMENT_FORBIDDEN (42501)          p_admin_id lacks platform.manage
--   ADJUSTMENT_AMOUNT_INVALID (22023)     not a positive amount
--   ADJUSTMENT_REFERENCE_REQUIRED (22023) blank reference
--   P0002                                 no such tournament
-- Locking the tournament serializes it with review_tournament_cancellation,
-- which reads the adjustment total.
-- =============================================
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
  IF p_admin_id IS NULL OR NOT has_global_permission_for_user(p_admin_id, 'platform.manage') THEN
    RAISE EXCEPTION 'ADJUSTMENT_FORBIDDEN: only a platform admin can record a payout adjustment'
      USING ERRCODE = '42501';
  END IF;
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

REVOKE EXECUTE ON FUNCTION record_payout_adjustment FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_payout_adjustment TO service_role;
