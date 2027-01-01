-- =============================================================================
-- ledger: functions (#1119)
-- The functions that book money on ledger, and those that read it. Each
-- writer books in the same transaction as the change it records. Functions
-- that read tournament_payout_summary (0194, after this file) are PL/pgSQL,
-- which resolves the view when it runs; a SQL body would fail to create.
-- record_gateway_fee, which books CHIP's fees, comes with pending_gateway_fees.
-- =============================================================================

-- The tournaments that nominate this organization for their payout, for a
-- caller who may answer the nominations (payout.beneficiary.respond); anyone
-- else gets no rows. Clients call it, so it checks the caller itself. It is a
-- definer function because the nominee can't read a draft tournament, and a
-- draft may already nominate; it gives only what answering needs.
-- pending: can still be accepted, so not cancelled, not yet accepted, and no
-- player has paid (no checkout entry on the ledger).
CREATE FUNCTION list_payout_nominations(p_org_id uuid)
RETURNS TABLE (
  tournament_id           uuid,
  tournament_name         varchar(255),
  status                  tournament_status,
  start_date              date,
  end_date                date,
  timezone                varchar(64),
  organizing_organization varchar(255),
  pending                 boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id, t.name, t.status, t.start_date, t.end_date, t.timezone, o.name,
         d.beneficiary_accepted_at IS NULL
           AND t.status <> 'cancelled'
           AND NOT EXISTS (
             SELECT 1 FROM ledger l
             WHERE l.tournament_id = t.id AND l.type = 'checkout'
           )
  FROM tournaments t
  JOIN tournament_details d ON d.tournament_id = t.id
  LEFT JOIN organizations o ON o.id = t.organization_id
  WHERE d.beneficiary_organization_id = p_org_id
    AND has_org_permission(p_org_id, 'payout.beneficiary.respond')
  ORDER BY t.start_date;
$$;

REVOKE EXECUTE ON FUNCTION list_payout_nominations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION list_payout_nominations(uuid) TO authenticated, service_role;

-- A platform admin approves or rejects an organizer's request to move a
-- paid tournament (#592). Approve, in one transaction under the tournament
-- lock:
--   * re-checks the request still applies: the tournament is published,
--     hasn't started, still has the dates the request was filed against,
--     and the new start is in the future and within 6 months of the
--     original start;
--   * refuses once organizer money has left (a payout entry on the ledger)
--     or is leaving (a processing payout);
--   * moves start_date, end_date, registration_deadline, an early close,
--     and every fee's early_bird_until and late_from by the start date's shift (the
--     schedule follows through shift_tournament_schedule);
--   * opens a keep-or-refund response for every confirmed registration on
--     a paid checkout attempt;
--   * sets the choice deadline: 3 days from now, or the new start if sooner.
-- Reject records the note (required) and changes nothing else.
-- Errors: P0002 not found; P0001 already reviewed; P0001 with a sentinel:
--   RESCHEDULE_NOT_ALLOWED: <tournament_not_published | tournament_started |
--     dates_changed | new_start_not_future | new_start_too_late |
--     schedule_outside_dates>
--   RESCHEDULE_BLOCKED_BY_PAYOUT: <detail>
CREATE FUNCTION review_tournament_reschedule(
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
  v_request      tournament_reschedule_requests;
  v_tournament   tournaments;
  v_now          timestamptz := now();
  v_note         text := NULLIF(btrim(p_review_note), '');
  v_shift        integer;
  v_new_start    timestamptz;
  v_new_deadline timestamptz;
  v_choice_until timestamptz;
  v_choices      integer := 0;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'a review note is required to reject' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_global_permission(p_reviewer_id, 'platform.tournament_reschedule.review');

  SELECT * INTO v_request
  FROM tournament_reschedule_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reschedule request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'reschedule request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'reject' THEN
    UPDATE tournament_reschedule_requests
    SET status      = 'rejected',
        reviewed_by = p_reviewer_id,
        reviewed_at = v_now,
        review_note = v_note
    WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'id',            v_request.id,
      'tournament_id', v_request.tournament_id,
      'status',        'rejected',
      'reviewed_at',   v_now
    );
  END IF;

  SELECT * INTO v_tournament
  FROM tournaments
  WHERE id = v_request.tournament_id
  FOR UPDATE;

  v_new_start := v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone;

  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF (v_tournament.start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.start_date <> v_request.old_start_date
     OR v_tournament.end_date <> v_request.old_end_date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: dates_changed' USING ERRCODE = 'P0001';
  END IF;
  IF v_new_start <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_not_future' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.new_start_date > (v_request.old_start_date + interval '6 months')::date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_too_late' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM ledger l
    WHERE l.tournament_id = v_tournament.id AND l.type = 'payout'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout has been sent' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payouts po
    WHERE po.tournament_id = v_tournament.id AND po.status = 'processing'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout is being sent' USING ERRCODE = 'P0001';
  END IF;

  v_shift := v_request.new_start_date - v_request.old_start_date;
  v_new_deadline := v_tournament.registration_deadline + make_interval(days => v_shift);
  IF v_tournament.published_at IS NOT NULL AND v_new_deadline < v_tournament.published_at THEN
    v_new_deadline := v_tournament.published_at;
  END IF;

  PERFORM set_config('app.reschedule_tournament_id', v_tournament.id::text, true);

  UPDATE tournaments
  SET start_date             = v_request.new_start_date,
      end_date               = v_request.new_end_date,
      registration_deadline  = v_new_deadline,
      registration_closed_at = CASE
        WHEN registration_closed_at IS NULL THEN NULL
        WHEN registration_closed_at >= registration_deadline THEN v_new_deadline
        ELSE LEAST(registration_closed_at, v_new_deadline)
      END
  WHERE id = v_tournament.id;

  IF EXISTS (
    SELECT 1 FROM tournament_schedules s
    WHERE s.tournament_id = v_tournament.id
      AND (s.starts_at < v_request.new_start_date::timestamp
           OR s.ends_at > (v_request.new_end_date + 1)::timestamp)
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: schedule_outside_dates' USING ERRCODE = 'P0001';
  END IF;

  UPDATE tournament_entry_fees
  -- LEAST and GREATEST skip NULLs, which would give a period to a fee without one.
  SET early_bird_until = CASE WHEN early_bird_until IS NOT NULL THEN
                           LEAST(early_bird_until + make_interval(days => v_shift), v_new_deadline)
                         END,
      -- A late price kept on while the deadline moved may be over 72 hours
      -- from it; it starts again within the 72 hours.
      late_from        = CASE WHEN late_from IS NOT NULL THEN
                           GREATEST(late_from + (v_new_deadline - v_tournament.registration_deadline),
                                    v_new_deadline - interval '72 hours')
                         END
  WHERE tournament_id = v_tournament.id
    AND (early_bird_until IS NOT NULL OR late_from IS NOT NULL);

  PERFORM set_config('app.reschedule_tournament_id', '', true);

  v_choice_until := LEAST(v_now + interval '3 days', v_new_start);

  UPDATE tournament_reschedule_requests
  SET status          = 'approved',
      reviewed_by     = p_reviewer_id,
      reviewed_at     = v_now,
      review_note     = v_note,
      choice_deadline = v_choice_until
  WHERE id = p_request_id;

  INSERT INTO tournament_reschedule_responses (request_id, registration_id)
  SELECT p_request_id, r.id
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = v_tournament.id
    AND r.status = 'confirmed'
    AND a.status = 'paid';
  GET DIAGNOSTICS v_choices = ROW_COUNT;

  RETURN jsonb_build_object(
    'id',              v_request.id,
    'tournament_id',   v_request.tournament_id,
    'status',          'approved',
    'reviewed_at',     v_now,
    'choice_deadline', v_choice_until,
    'old_start_date',  v_request.old_start_date,
    'old_end_date',    v_request.old_end_date,
    'new_start_date',  v_request.new_start_date,
    'new_end_date',    v_request.new_end_date,
    'choices_opened',  v_choices
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION review_tournament_reschedule(integer, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION review_tournament_reschedule(integer, uuid, text, text) TO service_role;

-- Settles a checkout attempt from CHIP's answer (idempotent, keyed by the
-- attempt).
--   paid  → if the attempt isn't paid yet and p_amount_cents (CHIP's total)
--           matches total_gross_cents: the attempt becomes paid, the
--           purchase is booked as one checkout entry on the ledger (none
--           for a free one), and each of its registrations not yet
--           confirmed is confirmed and pointed at its line. That includes a
--           registration whose attempt was superseded or expired: real
--           money wins. A mismatch changes nothing and is reported for ops.
--           A line whose registration was already confirmed (or withdrawn) on
--           another line is a second payment: it gets a 'duplicate_payment'
--           refund at once, which holds the payout until it settles (#1006).
--           On a tournament cancelled since, each newly confirmed paid line
--           gets its refund queued at once; during a reschedule's choice
--           window, a checkout started before the approval gets the same
--           keep-or-refund response.
--   !paid → only a still-pending attempt fails. A registration whose
--           current line is on it is cancelled (payment_failed).
-- Locks the tournament (share), the attempt, then its registrations.
-- newly_confirmed lists only the registrations this call confirmed, so the
-- "You're registered" email goes out once per participant.
-- p_gateway_fee_cents is the fee when CHIP's answer has one (record_gateway_fee).
CREATE FUNCTION settle_checkout_attempt(
  p_checkout_attempt_id uuid,
  p_paid                boolean,
  p_amount_cents        integer DEFAULT NULL,
  p_payment_method      varchar(50) DEFAULT NULL,
  p_gateway_fee_cents   integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt         checkout_attempts;
  v_line            payments;
  v_amount_mismatch boolean := false;
  v_newly           uuid[] := ARRAY[]::uuid[];
  v_registrations   uuid[];
  v_duplicates      uuid[] := ARRAY[]::uuid[];
  v_refunded        uuid[] := ARRAY[]::uuid[];
  v_choices         uuid[] := ARRAY[]::uuid[];
  v_tournament      tournaments;
  v_reschedule      tournament_reschedule_requests;
BEGIN
  -- The tournament first, in share mode: the order start_checkout locks in,
  -- and it waits for a cancellation or reschedule approval that is updating
  -- the tournament, so this sees its outcome and it sees this one's.
  SELECT t.* INTO v_tournament
  FROM tournaments t
  WHERE t.id = (SELECT tournament_id FROM checkout_attempts WHERE id = p_checkout_attempt_id)
  FOR SHARE;

  SELECT * INTO v_attempt
  FROM checkout_attempts
  WHERE id = p_checkout_attempt_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout attempt % not found', p_checkout_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(array_agg(registration_id ORDER BY id), ARRAY[]::uuid[])
  INTO v_registrations
  FROM payments
  WHERE checkout_attempt_id = p_checkout_attempt_id;

  IF p_paid THEN
    IF v_attempt.status = 'paid' THEN
      IF p_gateway_fee_cents > 0 THEN
        PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_attempt_id => p_checkout_attempt_id);
      END IF;
    ELSE
      IF p_amount_cents IS NOT NULL AND p_amount_cents <> v_attempt.total_gross_cents THEN
        v_amount_mismatch := true;
      ELSE
        UPDATE checkout_attempts
        SET status         = 'paid',
            paid_at        = now(),
            payment_method = COALESCE(p_payment_method, payment_method)
        WHERE id = p_checkout_attempt_id;

        IF v_attempt.total_gross_cents > 0 THEN
          INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, checkout_attempt_id)
          VALUES ('checkout', v_attempt.total_gross_cents, v_attempt.currency,
                  v_tournament.id, v_tournament.organization_id, p_checkout_attempt_id);
          PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_attempt_id => p_checkout_attempt_id);
        END IF;

        FOR v_line IN
          SELECT * FROM payments
          WHERE checkout_attempt_id = p_checkout_attempt_id
          ORDER BY id
        LOOP
          UPDATE registrations
          SET status              = 'confirmed',
              confirmed_at        = now(),
              current_payment_id  = v_line.id,
              cancelled_at        = NULL,
              cancellation_reason = NULL
          WHERE id = v_line.registration_id
            AND status IN ('pending_payment', 'cancelled');
          IF FOUND THEN
            v_newly := v_newly || v_line.registration_id;
          ELSE
            -- Already confirmed (or withdrawn) on another line: this money came in twice.
            v_duplicates := v_duplicates || v_line.registration_id;
          END IF;
        END LOOP;

        INSERT INTO refunds (registration_id, payment_id, reason)
        SELECT p.registration_id, p.id, 'duplicate_payment'
        FROM payments p
        WHERE p.checkout_attempt_id = p_checkout_attempt_id
          AND p.registration_id = ANY (v_duplicates)
          AND p.gross_amount_cents > 0;

        IF v_tournament.status = 'cancelled' AND cardinality(v_newly) > 0 THEN
          WITH queued AS (
            INSERT INTO refunds (registration_id, payment_id, reason)
            SELECT p.registration_id, p.id, 'tournament_cancelled'
            FROM payments p
            WHERE p.checkout_attempt_id = p_checkout_attempt_id
              AND p.registration_id = ANY (v_newly)
              AND p.gross_amount_cents > 0
            RETURNING registration_id
          )
          SELECT COALESCE(array_agg(registration_id), ARRAY[]::uuid[]) INTO v_refunded FROM queued;
        END IF;

        IF v_tournament.status <> 'cancelled' AND cardinality(v_newly) > 0 THEN
          SELECT * INTO v_reschedule
          FROM tournament_reschedule_requests
          WHERE tournament_id = v_tournament.id
            AND status = 'approved'
            AND choice_deadline > now()
            AND reviewed_at > v_attempt.created_at
          ORDER BY reviewed_at DESC
          LIMIT 1;
          IF FOUND THEN
            WITH opened AS (
              INSERT INTO tournament_reschedule_responses (request_id, registration_id)
              SELECT v_reschedule.id, r FROM unnest(v_newly) AS r
              ON CONFLICT DO NOTHING
              RETURNING registration_id
            )
            SELECT COALESCE(array_agg(registration_id), ARRAY[]::uuid[]) INTO v_choices FROM opened;
          END IF;
        END IF;
      END IF;
    END IF;
  ELSIF v_attempt.status = 'pending' THEN
    UPDATE checkout_attempts SET status = 'failed' WHERE id = p_checkout_attempt_id;

    UPDATE registrations r
    SET status              = 'cancelled',
        cancelled_at        = now(),
        cancellation_reason = 'payment_failed'
    FROM payments p
    WHERE p.checkout_attempt_id = p_checkout_attempt_id
      AND r.id = p.registration_id
      AND r.current_payment_id = p.id
      AND r.status = 'pending_payment';
  END IF;

  RETURN jsonb_build_object(
    'checkout_attempt_id',        p_checkout_attempt_id,
    'registration_ids',           to_jsonb(v_registrations),
    'already_processed',          v_attempt.status = 'paid',
    'amount_mismatch',            v_amount_mismatch,
    'newly_confirmed',            to_jsonb(v_newly),
    'refund_queued',              to_jsonb(v_refunded),
    'reschedule_request_id',      CASE WHEN cardinality(v_choices) > 0 THEN v_reschedule.id END,
    'reschedule_choice_opened',   to_jsonb(v_choices),
    'duplicate_payment',          cardinality(v_duplicates) > 0,
    'duplicate_registration_ids', to_jsonb(v_duplicates)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar, integer) TO service_role;

-- Records a CHIP chargeback (#916), idempotent by CHIP payment id. Books a
-- chargeback entry on the ledger for each line it covers: every line of the
-- purchase still standing (something left to refund, not charged back) when
-- the amount is their total, else the first standing line of exactly that
-- amount. A line is charged back for what we still hold of it: what was paid,
-- less the refunds that have gone out or are on their way. An amount matching
-- neither books nothing; the dispute is still recorded and shows on the admin
-- page. The organizer bears the line's net share; the registration keeps its
-- seat and is flagged by the dispute. A refund queued for a line and not sent
-- yet is then never sent. Returns the shortfall (what the organizer now owes
-- back, if paid out already).
CREATE FUNCTION record_chargeback(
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

-- Records a chargeback reversed in our favour, idempotent. Found by its
-- CHIP payment id (or reversal id), else the purchase's only unreversed
-- dispute. Marks it reversed and adds a chargeback_reversal entry on the
-- ledger for each line it booked, returning the money to the tournament.
-- refund_by_hand_cents is what a cancelled tournament now owes on those
-- lines and nothing will send: the cancellation skipped them.
CREATE FUNCTION record_chargeback_reversal(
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

-- Chargebacks, open first, for /admin/chargebacks, or one tournament's for
-- its manage page. booked_cents and organizer_loss_cents are net of
-- reversals: a reversed dispute shows 0.
CREATE FUNCTION list_chargebacks(p_tournament_id uuid DEFAULT NULL)
RETURNS TABLE (
  id                   integer,
  status               chargeback_status,
  tournament_id        uuid,
  tournament_name      text,
  organization_name    text,
  payer_name           text,
  player_names         text[],
  amount_cents         integer,
  booked_cents         integer,
  organizer_loss_cents integer,
  payment_method       text,
  opened_at            timestamptz,
  resolved_at          timestamptz,
  shortfall_cents      integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT
    cb.id,
    cb.status,
    cb.tournament_id,
    t.name::text,
    o.name::text,
    NULLIF(concat_ws(' ', payer.first_name, payer.last_name), ''),
    COALESCE((
      SELECT array_agg(concat_ws(' ', pl.first_name, pl.last_name) ORDER BY l.id)
      FROM ledger l
      JOIN payments p      ON p.id = l.payment_id
      JOIN registrations r ON r.id = p.registration_id
      JOIN players pl      ON pl.id = r.player_id
      WHERE l.chargeback_id = cb.id AND l.type = 'chargeback'
    ), '{}'),
    cb.amount_cents,
    COALESCE((
      SELECT -SUM(l.amount_cents) FROM ledger l
      WHERE l.chargeback_id = cb.id AND l.type IN ('chargeback', 'chargeback_reversal')
    ), 0)::integer,
    COALESCE((
      SELECT SUM(l.platform_fee_cents - l.amount_cents)
      FROM ledger l
      WHERE l.chargeback_id = cb.id AND l.type IN ('chargeback', 'chargeback_reversal')
    ), 0)::integer,
    cb.payment_method::text,
    cb.opened_at,
    cb.resolved_at,
    GREATEST(0, -COALESCE((
      SELECT SUM(s.net_payout_cents) FROM tournament_payout_summary s
      WHERE s.tournament_id = cb.tournament_id
    ), 0))::integer
  FROM chargebacks cb
  JOIN tournaments t ON t.id = cb.tournament_id
  LEFT JOIN organizations o ON o.id = t.organization_id
  LEFT JOIN checkout_attempts a ON a.id = cb.checkout_attempt_id
  LEFT JOIN players payer ON payer.user_id = a.payer_user_id
  WHERE p_tournament_id IS NULL OR cb.tournament_id = p_tournament_id
  ORDER BY cb.status = 'open' DESC, cb.opened_at DESC, cb.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION list_chargebacks(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_chargebacks(uuid) TO service_role;

-- The refund sweep's work list (POST /api/v1/cron/refunds, #496): checkout
-- refunds never sent to CHIP, oldest first, capped by p_limit, leaving out
-- those queued less than p_min_age ago (so the "tournament is off" email goes
-- out first), those with no CHIP purchase, and those with nothing left to send
-- because every line was charged back.
CREATE FUNCTION list_unfired_cancellation_refunds(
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

REVOKE EXECUTE ON FUNCTION list_unfired_cancellation_refunds(interval, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_unfired_cancellation_refunds(interval, integer) TO service_role;

-- Locks and stamps a checkout refund right before it is sent to CHIP, so two
-- callers can't both send it, and works out the amount: every line in it,
-- added up. A line charged back since it was queued is moved to a checkout
-- refund of its own, unsent: its money is already with the payer, and the rest
-- must still settle as a whole. If the dispute is reversed, the sweep picks it
-- up from there. already_refunded_cents is what the purchase had given back
-- before this one, so the caller can tell from CHIP's own figures whether it
-- already went through.
CREATE FUNCTION claim_refund_fire(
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

REVOKE EXECUTE ON FUNCTION claim_refund_fire(integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_refund_fire(integer, interval) TO service_role;

-- Checkout refunds still owed that nothing is moving, for the admin "Stuck
-- refunds" page and dashboard count, oldest first: one row each, with its
-- players and the total. Lists exactly what claim_refund_fire would accept,
-- plus those with no CHIP purchase, which need a hand. A never-sent one only
-- counts as stuck once the sweep has had p_min_age to reach it. Lines charged
-- back are left out.
CREATE FUNCTION list_stuck_refunds(p_min_age interval)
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

-- Settles a checkout refund from CHIP's answer. Paid: one 'refund' entry on
-- the ledger per refund in it, for that refund's amount, in the same
-- transaction that stamps processed_at. They are booked one at a time: a line
-- can have two refunds in one checkout refund, and the second one's commission
-- depends on the first. Failed: failed_at keeps the first failure, and the
-- refund stays owed. Idempotent: CHIP's answer and its webhook can both
-- arrive. newly_settled / newly_failed gate the email to one per outcome.
-- p_gateway_fee_cents is the fee when CHIP's answer has one.
CREATE FUNCTION settle_refund(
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

-- Records a refund made in the CHIP dashboard (#498), idempotent by CHIP
-- refund id. Matches the amount to what is left of the purchase's lines: all of
-- them when it is their total, else the first with exactly that much left. Each
-- matched line gets a 'gateway_dashboard' refund, settled at once (a refund
-- entry on the ledger), under one checkout refund of their own, never one still
-- waiting to be sent. Part of a fee is recorded when the checkout has one
-- paying player; with several, CHIP doesn't say whose it was. An amount
-- matching nothing records nothing and is reported 'unmatched' for ops.
CREATE FUNCTION record_out_of_band_refund(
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

-- How much may be paid early for a tournament right now, with the
-- arithmetic laid out for the admin review page:
--   ceiling = FLOOR(net_revenue * EARLY_PAYOUT_MAX_PCT / 100)
--   cap     = LEAST(available, ceiling - early payouts already committed)
-- "Committed" is every early_payout_requests row awaiting review or
-- approved: at its paid transfers' ledger amount once paid (two when one
-- completed after its retry went out), else at the
-- requested amount (an approved request whose transfer failed still holds
-- it, for the retry). p_exclude_request_id is the request under review,
-- which must not count against itself.
CREATE FUNCTION early_payout_cap(
  p_tournament_id      uuid,
  p_exclude_request_id integer DEFAULT NULL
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
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  -- Mirrors EARLY_PAYOUT_MAX_PCT in src/services/payouts/constants.ts.
  c_max_pct CONSTANT integer := 50;
BEGIN
  RETURN QUERY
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
      COALESCE((
        SELECT SUM(rf.amount_cents)
        FROM refunds rf
        JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
        JOIN payments p ON p.id = rf.payment_id
        WHERE p.tournament_id = p_tournament_id
          AND cr.processed_at IS NULL
          AND NOT is_payment_charged_back(p.id)
      ), 0)::bigint AS live_refunds,
      COALESCE((
        SELECT SUM(COALESCE((
                 SELECT -SUM(l.amount_cents)
                 FROM payouts po
                 JOIN ledger l ON l.payout_id = po.id AND l.type = 'payout'
                 WHERE po.early_payout_request_id = r.id AND po.status = 'paid'
               ), r.amount_cents))
        FROM early_payout_requests r
        WHERE r.tournament_id = p_tournament_id
          AND r.status IN ('pending', 'approved')
          AND r.id IS DISTINCT FROM p_exclude_request_id
      ), 0)::bigint AS committed,
      available_payout_cents(p_tournament_id, NULL, p_exclude_request_id) AS available
  )
  SELECT
    f.net_revenue,
    f.paid_payouts,
    f.live_refunds,
    c_max_pct,
    GREATEST(0, FLOOR(f.net_revenue * c_max_pct / 100.0))::bigint,
    f.committed,
    f.available,
    GREATEST(0, LEAST(f.available::bigint, FLOOR(f.net_revenue * c_max_pct / 100.0)::bigint - f.committed))::integer
  FROM figures f;
END;
$$;

REVOKE EXECUTE ON FUNCTION early_payout_cap(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION early_payout_cap(uuid, integer) TO service_role;

-- Settles a payout from CHIP Send's answer. Paid: books a payout entry on
-- the ledger for what CHIP says left (p_amount_cents, else the payout's
-- amount), the only record of the settled amount, and marks the payout
-- paid (trg_payouts_booked holds the two together). over_payout flags a
-- settled amount above what was available. Failed: marks it failed.
-- A paid answer for a payout already failed (CHIP sent it after all) is
-- booked too, and its pending retry, if any, is stopped (failed,
-- superseded_by_late_paid) before it goes out. Any other answer for a
-- settled payout is an idempotent no-op.
-- CHIP lists the fee apart from the payout, so it is marked pending here and the
-- daily job asks for it (pending_gateway_fees).
CREATE FUNCTION settle_payout(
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

-- Each tournament's payout position for one organization: the tournaments
-- it organized, plus those whose payout it has accepted as beneficiary.
-- Drafts have no money to show. recipient_problem surfaces a recipient that
-- has lapsed (agreement bumped, bank account replaced) on both dashboards
-- instead of failing silently in the sweep. early_requests_used counts the
-- request_seq slots held (every request not rejected); early_payout_cap_cents
-- and early_payout_problem answer "can we ask for money early, and how much".
CREATE FUNCTION list_organization_payout_overview(p_org_id uuid)
RETURNS TABLE (
  tournament_id              uuid,
  tournament_name            varchar(255),
  tournament_status          tournament_status,
  organizing_organization_id uuid,
  organizing_organization    varchar(255),
  recipient_organization_id  uuid,
  recipient_organization     varchar(255),
  is_beneficiary             boolean,
  net_revenue_cents          bigint,
  paid_payouts_cents         bigint,
  available_cents            integer,
  early_requests_used        integer,
  recipient_problem          text,
  early_payout_cap_cents     integer,
  early_payout_problem       text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH visible AS (
    SELECT t.*, tournament_payout_recipient(t.id) AS recipient_id
    FROM tournaments t
    LEFT JOIN tournament_details d ON d.tournament_id = t.id
    WHERE t.status <> 'draft'
      AND (
        t.organization_id = p_org_id
        OR (d.beneficiary_organization_id = p_org_id AND d.beneficiary_accepted_at IS NOT NULL)
      )
  )
  SELECT
    v.id,
    v.name,
    v.status,
    v.organization_id,
    organizer.name,
    v.recipient_id,
    recipient.name,
    v.organization_id IS DISTINCT FROM p_org_id,
    COALESCE(s.net_revenue_cents, 0)::bigint,
    COALESCE(s.total_payouts_cents, 0)::bigint,
    available_payout_cents(v.id),
    (
      SELECT count(*)::integer
      FROM early_payout_requests r
      WHERE r.tournament_id = v.id AND r.status <> 'rejected'
    ),
    payout_recipient_problem(v.recipient_id),
    (SELECT c.cap_cents FROM early_payout_cap(v.id) c),
    early_payout_problem(v.id)
  FROM visible v
  LEFT JOIN organizations organizer ON organizer.id = v.organization_id
  LEFT JOIN organizations recipient ON recipient.id = v.recipient_id
  LEFT JOIN tournament_payout_summary s ON s.tournament_id = v.id
  ORDER BY v.start_date DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION list_organization_payout_overview(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_organization_payout_overview(uuid) TO service_role;

-- Records money an organizer paid back (#991) as an adjustment entry on the
-- ledger, against the tournament's organizing organization. Server-only:
-- the admin API passes the signed-in admin as p_admin_id, the audit actor.
-- Errors:
--   ADJUSTMENT_FORBIDDEN (42501)          p_admin_id lacks platform.payout.adjust
--   ADJUSTMENT_AMOUNT_INVALID (22023)     not a positive amount
--   ADJUSTMENT_REFERENCE_REQUIRED (22023) blank reference
--   P0002                                 no such tournament
-- Locking the tournament serialises it with review_tournament_cancellation,
-- which reads what the ledger holds.
CREATE FUNCTION record_payout_adjustment(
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
  v_org      uuid;
  v_entry_id bigint;
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.payout.adjust', 'ADJUSTMENT_FORBIDDEN');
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

  INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, manual_reference)
  VALUES ('adjustment', p_amount_cents, p_tournament_id, v_org, btrim(p_reference))
  RETURNING id INTO v_entry_id;

  RETURN jsonb_build_object(
    'ledger_id',     v_entry_id,
    'tournament_id', p_tournament_id,
    'amount_cents',  p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_payout_adjustment(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_payout_adjustment(uuid, integer, text, uuid) TO service_role;

-- trg_refunds_booked, at commit: a checkout refund's processed_at is set
-- exactly when every refund in it has a refund entry on the ledger, for the
-- refund's own line and amount, booked at processed_at.
CREATE FUNCTION check_refund_booked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund_id          integer;
  v_checkout_refund_id integer;
  v_wrong              integer;
BEGIN
  IF TG_TABLE_NAME = 'ledger' THEN
    IF NEW.type <> 'refund' THEN
      RETURN NULL;
    END IF;
    v_refund_id := NEW.refund_id;
  ELSIF TG_TABLE_NAME = 'checkout_refunds' THEN
    v_checkout_refund_id := NEW.id;
  ELSE
    v_refund_id := NEW.id;
  END IF;

  SELECT rf.id INTO v_wrong
  FROM refunds rf
  JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
  LEFT JOIN ledger l ON l.type = 'refund' AND l.refund_id = rf.id
  WHERE (rf.id = v_refund_id OR rf.checkout_refund_id = v_checkout_refund_id)
    AND ((cr.processed_at IS NOT NULL) <> (l.id IS NOT NULL)
         OR (l.id IS NOT NULL
             AND (l.payment_id <> rf.payment_id OR l.created_at <> cr.processed_at
                  OR l.amount_cents <> -rf.amount_cents)))
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'REFUND_NOT_BOOKED: refund % must be processed exactly when a refund entry for its line is booked at processed_at', v_wrong
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_refund_booked() FROM PUBLIC, anon, authenticated;

-- trg_payouts_booked, at commit: a payout is paid exactly when a payout
-- entry on the ledger points at it.
CREATE FUNCTION check_payout_booked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'ledger' THEN
    IF NEW.type <> 'payout' THEN
      RETURN NULL;
    END IF;
    v_payout_id := NEW.payout_id;
  ELSE
    v_payout_id := NEW.id;
  END IF;

  IF EXISTS (SELECT 1 FROM payouts WHERE id = v_payout_id AND status = 'paid')
     <> EXISTS (SELECT 1 FROM ledger WHERE type = 'payout' AND payout_id = v_payout_id) THEN
    RAISE EXCEPTION 'PAYOUT_NOT_BOOKED: payout % must be paid exactly when a payout entry is booked for it', v_payout_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_payout_booked() FROM PUBLIC, anon, authenticated;

-- How much of our commission goes back when p_amount_cents more of a line does:
-- what we still hold for it, less the commission on what the player ends up
-- paying. The minimum applies to that too, up to the amount itself, so the
-- organizer never pays us more than the player paid. Once all of it has gone
-- back, so has all the commission.
CREATE FUNCTION returned_commission(p_payment_id bigint, p_amount_cents integer)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_paid integer;
  v_fee  integer;
  v_rate numeric;
  v_min  integer;
  v_left integer;
BEGIN
  SELECT p.gross_amount_cents + COALESCE(SUM(l.amount_cents), 0),
         p.platform_fee_cents + COALESCE(SUM(l.platform_fee_cents), 0),
         d.commission_rate, d.commission_min_cents
  INTO v_paid, v_fee, v_rate, v_min
  FROM payments p
  LEFT JOIN tournament_details d ON d.tournament_id = p.tournament_id
  LEFT JOIN ledger l ON l.payment_id = p.id
  WHERE p.id = p_payment_id
  GROUP BY p.id, d.tournament_id;

  v_left := v_paid - p_amount_cents;
  IF v_left <= 0 THEN
    RETURN v_fee;
  END IF;
  RETURN v_fee - LEAST(
    v_fee,
    v_left,
    (SELECT a.platform_fee_cents FROM compute_registration_amounts(v_left, v_rate, v_min) a)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION returned_commission(bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION returned_commission(bigint, integer) TO service_role;

-- A platform admin gives p_amount_cents back to each of these players, who keep
-- their places. All of them or none. The refund sweep sends the refunds, like
-- any other.
--   * One already waiting to be sent has to finish first, so pressing the button
--     twice can't refund a player twice.
--   * Refused while a payout is being sent. Once one has gone out, the
--     organizer's balance has to cover their share of every refund still owed;
--     if it doesn't, they pay back what is missing first
--     (record_payout_adjustment), as for a cancellation.
-- Errors: P0002 not found; 22023 bad input; P0001 with a sentinel:
--   REFUND_FORBIDDEN
--   REFUND_NOT_ALLOWED: <tournament_not_published | player_not_paid | charged_back>
--   REFUND_ALREADY_QUEUED
--   REFUND_EXCEEDS_PAYMENT: <the least any of them has left, in cents>
--   REFUND_BLOCKED_BY_PAYOUT: sending
--   REFUND_BLOCKED_BY_PAYOUT: <cents missing>
CREATE FUNCTION refund_part_of_fee(
  p_tournament_id    uuid,
  p_registration_ids uuid[],
  p_amount_cents     integer,
  p_note             text,
  p_admin_id         uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status   tournament_status;
  v_ids      uuid[];
  v_payments bigint[];
  v_least    integer;
  v_owed     bigint;
  v_balance  bigint;
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.refund.create', 'REFUND_FORBIDDEN');
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'the refund must be a positive amount, got %', p_amount_cents USING ERRCODE = '22023';
  END IF;
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION 'a reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_registration_ids) x WHERE x IS NOT NULL;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'at least one player is required' USING ERRCODE = '22023';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'published' THEN
    RAISE EXCEPTION 'REFUND_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM payouts WHERE tournament_id = p_tournament_id AND status = 'processing') THEN
    RAISE EXCEPTION 'REFUND_BLOCKED_BY_PAYOUT: sending' USING ERRCODE = 'P0001';
  END IF;

  SELECT array_agg(p.id ORDER BY p.id), min(refundable_cents(p.id)) INTO v_payments, v_least
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id AND p.gross_amount_cents > 0
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id AND c.status = 'paid'
  WHERE r.id = ANY (v_ids)
    AND r.tournament_id = p_tournament_id
    AND r.status = 'confirmed';
  IF COALESCE(cardinality(v_payments), 0) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'REFUND_NOT_ALLOWED: player_not_paid' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_payments) x WHERE is_payment_charged_back(x)) THEN
    RAISE EXCEPTION 'REFUND_NOT_ALLOWED: charged_back' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM refunds rf
    JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
    WHERE rf.payment_id = ANY (v_payments)
      AND cr.processed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'REFUND_ALREADY_QUEUED' USING ERRCODE = 'P0001';
  END IF;
  IF v_least < p_amount_cents THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT: %', v_least USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO refunds (registration_id, payment_id, amount_cents, reason, note, created_by)
  SELECT p.registration_id, p.id, p_amount_cents, 'overcharged', btrim(p_note), p_admin_id
  FROM payments p
  WHERE p.id = ANY (v_payments)
  ORDER BY p.id;

  IF EXISTS (SELECT 1 FROM ledger WHERE tournament_id = p_tournament_id AND type = 'payout') THEN
    SELECT COALESCE(SUM(o.owed - returned_commission(o.payment_id, o.owed)), 0) INTO v_owed
    FROM (
      SELECT rf.payment_id, SUM(rf.amount_cents)::integer AS owed
      FROM refunds rf
      JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
      JOIN payments p          ON p.id = rf.payment_id
      WHERE p.tournament_id = p_tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(rf.payment_id)
      GROUP BY rf.payment_id
    ) o;
    SELECT COALESCE(SUM(s.net_payout_cents), 0) INTO v_balance
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id;
    IF v_owed > v_balance THEN
      RAISE EXCEPTION 'REFUND_BLOCKED_BY_PAYOUT: %', v_owed - v_balance USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'tournament_id', p_tournament_id,
    'refunds',       cardinality(v_payments),
    'total_cents',   cardinality(v_payments)::bigint * p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION refund_part_of_fee(uuid, uuid[], integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refund_part_of_fee(uuid, uuid[], integer, text, uuid) TO service_role;
