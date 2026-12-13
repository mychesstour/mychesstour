-- =============================================================================
-- Remove the unused refund review columns (#989, from the second #861 review).
--
-- refunds carried an approval workflow that never existed: nothing wrote
-- status 'rejected' or reviewed_by, nothing read reviewed_by / reviewed_at,
-- and settle_refund set status = 'approved' and reviewed_at in the same
-- update as processed_at. status, reviewed_by, reviewed_at, their CHECKs and
-- the refund_status enum go. A refund's state is derived the way prize_returns
-- does it:
--   settled    processed_at IS NOT NULL
--   failed     failed_at IS NOT NULL (kept after a successful retry, as history)
--   in flight  last_fired_at IS NOT NULL
--
-- uniq_active_refund_per_registration (WHERE status <> 'rejected') becomes
-- uniq_refund_per_registration over every row: a registration is refunded at
-- most once. It stays a unique index, not a UNIQUE constraint, so PostgREST
-- keeps embedding refunds under a registration as an array. The ON CONFLICT
-- callers (review_tournament_cancellation, choose_reschedule_option) drop the
-- index predicate. claim_refund_fire loses its 'rejected' refusal.
--
-- chip_refund_id gets a partial index for the webhook correlation and the
-- already-recorded check. It can't be unique: record_out_of_band_refund gives
-- one CHIP refund id to every line of a purchase it refunds whole.
-- =============================================================================

CREATE OR REPLACE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  refund_id     uuid,
  tournament_id uuid,
  requested_at  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, t.id, rf.requested_at
  FROM refunds rf
  JOIN registrations r     ON r.id = rf.registration_id
  JOIN tournaments t       ON t.id = r.tournament_id
  JOIN payments p          ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
   AND a.chip_purchase_id IS NOT NULL
  WHERE (t.status = 'cancelled' OR rf.reason = 'tournament_rescheduled')
    AND rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND rf.last_fired_at IS NULL
    AND rf.requested_at <= now() - p_min_age
  ORDER BY rf.requested_at, rf.id
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION claim_refund_fire(
  p_refund_id uuid,
  p_min_age   interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund   refunds;
  v_attempt  checkout_attempts;
  v_refunded integer;
BEGIN
  SELECT * INTO v_refund FROM refunds WHERE id = p_refund_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_refund.processed_at IS NOT NULL
     OR v_refund.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_refund.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT a.* INTO v_attempt
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.id = v_refund.registration_id;

  IF v_attempt.chip_purchase_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  SELECT coalesce(sum(rf.refund_amount_cents), 0)::integer INTO v_refunded
  FROM payments p
  JOIN refunds rf ON rf.registration_id = p.registration_id
  WHERE p.checkout_attempt_id = v_attempt.id
    AND rf.id <> v_refund.id
    AND rf.processed_at IS NOT NULL;

  UPDATE refunds SET last_fired_at = now() WHERE id = p_refund_id;

  RETURN jsonb_build_object(
    'claimed', true,
    'original_chip_purchase_id', v_attempt.chip_purchase_id,
    'refund_amount_cents', v_refund.refund_amount_cents,
    'purchase_total_cents', v_attempt.total_gross_cents,
    'already_refunded_cents', v_refunded
  );
END;
$$;

CREATE OR REPLACE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  refund_id                 uuid,
  registration_id           uuid,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  amount_cents              integer,
  requested_at              timestamptz,
  last_fired_at             timestamptz,
  failed_at                 timestamptz,
  original_chip_purchase_id varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, rf.registration_id, t.id, t.name,
         NULLIF(trim(concat_ws(' ', u.first_name, u.last_name)), ''),
         u.email,
         rf.refund_amount_cents, rf.requested_at, rf.last_fired_at, rf.failed_at,
         a.chip_purchase_id
  FROM refunds rf
  JOIN registrations r ON r.id = rf.registration_id
  JOIN tournaments t   ON t.id = r.tournament_id
  LEFT JOIN payments p ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  LEFT JOIN payments cp ON cp.id = r.current_payment_id
  LEFT JOIN users u     ON u.id = cp.user_id
  WHERE rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND refund_fire_due(rf.last_fired_at, p_min_age)
    AND (rf.last_fired_at IS NOT NULL OR rf.requested_at <= now() - p_min_age)
  ORDER BY rf.requested_at, rf.id;
$$;

CREATE OR REPLACE FUNCTION public.settle_refund(p_refund_id uuid, p_chip_refund_id character varying, p_paid boolean, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_refund   refunds;
  v_src      payments;
  v_settled  boolean := false;
  v_payment  uuid;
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
      payment_method, status, paid_at
    ) VALUES (
      'refund', v_src.tournament_id, v_src.registration_id, v_src.user_id, v_src.organization_id,
      v_src.gross_amount_cents, v_src.platform_fee_cents, v_src.net_amount_cents, v_src.currency,
      p_payment_method, 'paid', now()
    )
    RETURNING id INTO v_payment;

    UPDATE refunds
      SET chip_refund_id = p_chip_refund_id,
          payment_id     = v_payment,
          processed_at   = now()
      WHERE id = p_refund_id;

    v_settled := true;
  ELSE
    -- Failure: record the CHIP refund id for traceability but leave the refund
    -- unprocessed so a retry can re-fire it.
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
$function$;

CREATE OR REPLACE FUNCTION public.record_out_of_band_refund(p_chip_purchase_id character varying, p_chip_refund_id character varying, p_amount_cents integer, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_attempt      checkout_attempts;
  v_targets      uuid[];
  v_all          uuid[];
  v_one          uuid;
  v_remaining    bigint;
  v_refund_id    uuid;
  v_refund_ids   uuid[] := '{}';
  v_registration uuid;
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
        SELECT 1 FROM refunds rf WHERE rf.registration_id = p.registration_id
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
    INSERT INTO refunds (registration_id, refund_amount_cents, reason, requested_by, requested_at)
    SELECT r.id, p.gross_amount_cents, 'chip_dashboard', NULL, now()
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = v_registration
    RETURNING id INTO v_refund_id;

    PERFORM settle_refund(v_refund_id, p_chip_refund_id, true, p_payment_method);

    v_refund_ids := v_refund_ids || v_refund_id;
  END LOOP;

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_targets),
    'amount_cents',     p_amount_cents
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tournament_payout_block_reason(p_tournament_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p_tournament_id)
      THEN 'tournament_not_found'
    WHEN EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p_tournament_id AND t.status = 'cancelled')
      THEN 'tournament_cancelled'
    WHEN EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
    )
      THEN 'cancellation_pending'
    WHEN EXISTS (
      SELECT 1 FROM tournament_reschedule_requests q
      WHERE q.tournament_id = p_tournament_id
        AND (q.status = 'pending' OR (q.status = 'approved' AND q.choice_deadline > now()))
    )
      THEN 'reschedule_pending'
    WHEN EXISTS (
      SELECT 1 FROM refunds rf
      JOIN registrations r ON r.id = rf.registration_id
      WHERE r.tournament_id = p_tournament_id
        AND rf.processed_at IS NULL
    )
      THEN 'refund_pending'
    WHEN EXISTS (
      SELECT 1 FROM chargebacks cb
      WHERE cb.tournament_id = p_tournament_id
        AND cb.status = 'open'
        AND cb.checkout_attempt_id IS NOT NULL
    )
      THEN 'chargeback_open'
  END;
$$;

CREATE OR REPLACE FUNCTION early_payout_cap(
  p_tournament_id     uuid,
  p_exclude_payout_id uuid DEFAULT NULL
)
RETURNS TABLE (
  net_revenue_cents     bigint,
  paid_payouts_cents    bigint,
  live_refund_cents     bigint,
  max_pct               integer,
  ceiling_cents         bigint,
  early_committed_cents bigint,
  available_cents       integer,
  cap_cents             integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH figures AS (
    SELECT
      COALESCE((
        SELECT SUM(s.net_revenue_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = p_tournament_id
      ), 0)::bigint AS net_revenue,
      COALESCE((
        SELECT SUM(s.total_payouts_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = p_tournament_id
      ), 0)::bigint AS paid_payouts,
      -- Refunds not yet settled. Any of these blocks an early payout outright, but
      -- the reviewer should see how much is at stake.
      COALESCE((
        SELECT SUM(rf.refund_amount_cents) FROM refunds rf
        JOIN registrations r ON r.id = rf.registration_id
        WHERE r.tournament_id = p_tournament_id
          AND rf.processed_at IS NULL
      ), 0)::bigint AS live_refunds,
      -- Mirrors EARLY_PAYOUT_MAX_PCT in src/services/payouts/constants.ts.
      50 AS pct,
      COALESCE((
        SELECT SUM(CASE WHEN p.status = 'paid'
                        THEN COALESCE(p.settled_amount_cents, p.amount_cents)
                        ELSE p.amount_cents END)
        FROM payouts p
        WHERE p.tournament_id = p_tournament_id
          AND p.kind = 'early'
          AND p.approval <> 'rejected'
          AND p.status <> 'failed'
          AND p.id IS DISTINCT FROM p_exclude_payout_id
      ), 0)::bigint AS committed,
      available_payout_cents(p_tournament_id, p_exclude_payout_id) AS available
  )
  SELECT
    f.net_revenue,
    f.paid_payouts,
    f.live_refunds,
    f.pct,
    GREATEST(0, FLOOR(f.net_revenue * f.pct / 100.0))::bigint,
    f.committed,
    f.available,
    GREATEST(0, LEAST(f.available::bigint, FLOOR(f.net_revenue * f.pct / 100.0)::bigint - f.committed))::integer
  FROM figures f;
$$;

CREATE OR REPLACE FUNCTION public.record_chargeback(p_chip_payment_id character varying, p_chip_purchase_id character varying, p_amount_cents integer, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_attempt    checkout_attempts;
  v_funding    prize_fundings;
  v_tournament uuid;
  v_existing   uuid;
  v_cb_id      uuid;
  v_remaining  bigint;
  v_all        uuid[];
  v_one        uuid;
  v_targets    uuid[];
  v_booked     integer := 0;
  v_loss       integer := 0;
  v_regs       uuid[] := '{}';
  v_shortfall  integer := 0;
BEGIN
  IF p_chip_payment_id IS NULL OR btrim(p_chip_payment_id) = '' THEN
    RAISE EXCEPTION 'a CHIP payment id is required' USING ERRCODE = '22023';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'a positive chargeback amount is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF FOUND THEN
    v_tournament := v_attempt.tournament_id;
  ELSE
    SELECT * INTO v_funding FROM prize_fundings WHERE chip_purchase_id = p_chip_purchase_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
    END IF;
    v_tournament := v_funding.tournament_id;
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_tournament FOR UPDATE;

  SELECT id INTO v_existing FROM chargebacks WHERE chip_payment_id = p_chip_payment_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_existing, 'tournament_id', v_tournament
    );
  END IF;

  INSERT INTO chargebacks (
    chip_payment_id, chip_purchase_id, tournament_id,
    checkout_attempt_id, prize_funding_id, amount_cents, payment_method
  ) VALUES (
    p_chip_payment_id, p_chip_purchase_id, v_tournament,
    v_attempt.id, v_funding.id, p_amount_cents, p_payment_method
  ) RETURNING id INTO v_cb_id;

  IF v_attempt.id IS NOT NULL THEN
    WITH lines AS (
      SELECT p.id, p.gross_amount_cents, p.created_at
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND p.type = 'registration'
        AND p.status = 'paid'
        AND NOT EXISTS (
          SELECT 1 FROM refunds rf
          WHERE rf.registration_id = p.registration_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM payments c
          WHERE c.type = 'chargeback' AND c.status = 'paid'
            AND c.registration_id = p.registration_id
        )
    )
    SELECT COALESCE(SUM(l.gross_amount_cents), 0),
           array_agg(l.id ORDER BY l.created_at, l.id),
           (array_agg(l.id ORDER BY l.created_at, l.id)
              FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
      INTO v_remaining, v_all, v_one
    FROM lines l;

    IF v_remaining > 0 AND p_amount_cents = v_remaining THEN
      v_targets := v_all;
    ELSIF v_one IS NOT NULL THEN
      v_targets := ARRAY[v_one];
    END IF;

    IF v_targets IS NOT NULL THEN
      INSERT INTO payments (
        type, tournament_id, registration_id, user_id, organization_id,
        gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
        payment_method, status, paid_at, chargeback_id
      )
      SELECT 'chargeback', p.tournament_id, p.registration_id, p.user_id, p.organization_id,
             p.gross_amount_cents, p.platform_fee_cents, p.net_amount_cents, p.currency,
             COALESCE(p_payment_method, p.payment_method), 'paid', now(), v_cb_id
      FROM payments p
      WHERE p.id = ANY (v_targets);

      SELECT COALESCE(SUM(gross_amount_cents), 0), COALESCE(SUM(net_amount_cents), 0),
             array_agg(registration_id ORDER BY created_at, id)
        INTO v_booked, v_loss, v_regs
      FROM payments WHERE chargeback_id = v_cb_id;
    END IF;

    SELECT GREATEST(0, -COALESCE(SUM(s.net_payout_cents), 0))::integer INTO v_shortfall
    FROM tournament_payout_summary s WHERE s.tournament_id = v_tournament;
  ELSE
    IF v_funding.status = 'paid' THEN
      v_booked := LEAST(p_amount_cents, v_funding.amount_cents - prize_funding_charged_back_cents(v_funding.id));
      IF v_booked > 0 THEN
        INSERT INTO payments (
          type, tournament_id, organization_id,
          gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
          payment_method, status, paid_at, chargeback_id
        )
        SELECT 'chargeback', p.tournament_id, p.organization_id,
               v_booked, 0, v_booked, p.currency,
               COALESCE(p_payment_method, p.payment_method), 'paid', now(), v_cb_id
        FROM payments p
        WHERE p.id = v_funding.payment_id;
      ELSE
        v_booked := 0;
      END IF;
    END IF;

    SELECT GREATEST(0, -COALESCE(pp.balance_cents, 0)) INTO v_shortfall
    FROM prize_pool_position(v_tournament) pp;
  END IF;

  RETURN jsonb_build_object(
    'recorded',             true,
    'chargeback_id',        v_cb_id,
    'tournament_id',        v_tournament,
    'kind',                 CASE WHEN v_attempt.id IS NOT NULL THEN 'registration' ELSE 'prize_funding' END,
    'booked_cents',         v_booked,
    'organizer_loss_cents', v_loss,
    'registration_ids',     to_jsonb(COALESCE(v_regs, '{}')),
    'shortfall_cents',      COALESCE(v_shortfall, 0)
  );
END;
$function$;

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
  -- recovered it (a payment_type='adjustment' row). A payout still being sent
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
      -- holds for the tournament (gross collected, net of refunds and payouts).
      SELECT COALESCE(SUM(p.gross_amount_cents), 0) INTO v_refunds_due
        FROM registrations r
        JOIN payments p ON p.id = r.current_payment_id
        WHERE r.tournament_id = v_request.tournament_id
          AND r.status = 'confirmed'
          AND p.type = 'registration'
          AND p.status = 'paid';
      SELECT COALESCE(SUM(s.net_collected_cents), 0) - v_paid_out INTO v_held
        FROM tournament_payout_summary s
        WHERE s.tournament_id = v_request.tournament_id;

      RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: % cents paid out, % cents short of the refunds',
        v_paid_out, GREATEST(v_refunds_due - v_held, 0)
        USING ERRCODE = 'P0001';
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
      registration_id, refund_amount_cents, reason, requested_by, requested_at
    )
    VALUES (p_registration_id, v_amount, 'tournament_rescheduled', p_actor_id, v_now)
    ON CONFLICT (registration_id) DO NOTHING
    RETURNING id INTO v_refund_id;

    IF v_refund_id IS NULL THEN
      SELECT id INTO v_refund_id
        FROM refunds
        WHERE registration_id = p_registration_id;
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

DROP INDEX uniq_active_refund_per_registration;

ALTER TABLE refunds
  DROP CONSTRAINT chk_reviewed_at,
  DROP CONSTRAINT chk_refund_reviewed_at_shape,
  DROP COLUMN status,
  DROP COLUMN reviewed_by,
  DROP COLUMN reviewed_at;

DROP TYPE refund_status;

CREATE UNIQUE INDEX uniq_refund_per_registration ON refunds (registration_id);
CREATE INDEX idx_refunds_chip_refund_id ON refunds (chip_refund_id) WHERE chip_refund_id IS NOT NULL;
