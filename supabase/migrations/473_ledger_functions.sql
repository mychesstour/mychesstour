-- =============================================================================
-- ledger: functions (#1119)
-- The functions that book money on ledger, and those that read it. Each
-- writer books in the same transaction as the change it records. Functions
-- that read tournament_payout_summary (477, after this file) are PL/pgSQL,
-- which resolves the view when it runs; a SQL body would fail to create.
-- A gateway_fee entry has no writer yet: CHIP's fee reports aren't read.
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
CREATE FUNCTION settle_checkout_attempt(
  p_checkout_attempt_id uuid,
  p_paid                boolean,
  p_amount_cents        integer DEFAULT NULL,
  p_payment_method      varchar(50) DEFAULT NULL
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
    IF v_attempt.status <> 'paid' THEN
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
          AND p.gross_amount_cents > 0
        ON CONFLICT (payment_id) DO NOTHING;

        IF v_tournament.status = 'cancelled' AND cardinality(v_newly) > 0 THEN
          WITH queued AS (
            INSERT INTO refunds (registration_id, payment_id, reason)
            SELECT p.registration_id, p.id, 'tournament_cancelled'
            FROM payments p
            WHERE p.checkout_attempt_id = p_checkout_attempt_id
              AND p.registration_id = ANY (v_newly)
              AND p.gross_amount_cents > 0
            ON CONFLICT (payment_id) DO NOTHING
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

REVOKE EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar) TO service_role;

-- Records a CHIP chargeback (#916), idempotent by CHIP payment id. Books a
-- chargeback entry on the ledger for each line it covers: every line of the
-- purchase still standing (no refund sent, not charged back) when the amount
-- is their total, else the first standing line of exactly that amount. An
-- amount matching neither books nothing; the dispute is still recorded and
-- shows on the admin page. The organizer bears the line's net share; the
-- registration keeps its seat and is flagged by the dispute. A refund
-- queued for a line and not sent yet is then never sent. Returns the
-- shortfall (what the organizer now owes back, if paid out already).
CREATE FUNCTION record_chargeback(
  p_chip_payment_id  varchar(255),
  p_chip_purchase_id varchar(255),
  p_amount_cents     integer,
  p_payment_method   varchar(50) DEFAULT NULL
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
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  SELECT id INTO v_existing FROM chargebacks WHERE chip_payment_id = p_chip_payment_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_existing, 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  INSERT INTO chargebacks (
    chip_payment_id, chip_purchase_id, tournament_id, checkout_attempt_id, amount_cents, payment_method
  ) VALUES (
    p_chip_payment_id, p_chip_purchase_id, v_attempt.tournament_id, v_attempt.id, p_amount_cents, p_payment_method
  ) RETURNING id INTO v_cb_id;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, p.gross_amount_cents
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND p.gross_amount_cents > 0
        AND NOT EXISTS (
          SELECT 1 FROM refunds rf
          WHERE rf.payment_id = p.id
            AND (rf.processed_at IS NOT NULL
                 OR rf.chip_refund_id IS NOT NULL
                 OR (rf.last_fired_at IS NOT NULL
                     AND (rf.failed_at IS NULL OR rf.failed_at < rf.last_fired_at)))
        )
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
    SELECT COALESCE(SUM(l.gross_amount_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
    FROM lines l;

    IF v_remaining > 0 AND p_amount_cents = v_remaining THEN
      v_targets := v_all;
    ELSIF v_one IS NOT NULL THEN
      v_targets := ARRAY[v_one];
    END IF;

    IF v_targets IS NOT NULL THEN
      INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
      SELECT 'chargeback', -p.gross_amount_cents, v_attempt.currency,
             v_attempt.tournament_id, v_org_id, p.id, v_cb_id
      FROM payments p
      WHERE p.id = ANY (v_targets)
      ORDER BY p.id;

      SELECT COALESCE(SUM(p.gross_amount_cents), 0), COALESCE(SUM(p.net_amount_cents), 0),
             array_agg(p.registration_id ORDER BY p.id)
      INTO v_booked, v_loss, v_regs
      FROM payments p
      WHERE p.id = ANY (v_targets);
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
  p_chip_payment_id  varchar(255),
  p_chip_purchase_id varchar(255)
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
  WHERE chip_payment_id = p_chip_payment_id OR reversal_chip_payment_id = p_chip_payment_id;

  IF v_id IS NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END INTO v_id
    FROM chargebacks
    WHERE chip_purchase_id = p_chip_purchase_id AND status <> 'reversed';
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
  SET status = 'reversed',
      resolved_at = now(),
      resolved_by = NULL,
      reversal_chip_payment_id = CASE
        WHEN p_chip_payment_id IS DISTINCT FROM chip_payment_id THEN p_chip_payment_id
      END
  WHERE id = v_cb.id;

  WITH restored AS (
    INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
    SELECT 'chargeback_reversal', -c.amount_cents, c.currency, c.tournament_id, c.organization_id,
           c.payment_id, c.chargeback_id
    FROM ledger c
    WHERE c.type = 'chargeback' AND c.chargeback_id = v_cb.id
    ORDER BY c.id
    ON CONFLICT DO NOTHING
    RETURNING amount_cents
  )
  SELECT COALESCE(SUM(amount_cents), 0)::integer INTO v_restored FROM restored;

  SELECT COALESCE(SUM(p.gross_amount_cents), 0)::integer INTO v_by_hand
  FROM ledger l
  JOIN payments p      ON p.id = l.payment_id
  JOIN registrations r ON r.current_payment_id = p.id AND r.status = 'confirmed'
  JOIN tournaments t   ON t.id = r.tournament_id AND t.status = 'cancelled'
  WHERE l.type = 'chargeback_reversal'
    AND l.chargeback_id = v_cb.id
    AND NOT EXISTS (SELECT 1 FROM refunds rf WHERE rf.payment_id = p.id);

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
      SELECT SUM(CASE l.type WHEN 'chargeback' THEN p.net_amount_cents ELSE -p.net_amount_cents END)
      FROM ledger l
      JOIN payments p ON p.id = l.payment_id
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

-- The refund sweep's work list (POST /api/v1/cron/refunds, #496): refunds
-- still owed that nobody has fired yet, on a cancelled tournament, from a
-- reschedule refund choice or for a second payment, oldest first, at most p_limit. Leaves out
-- refunds queued less than p_min_age ago (so the "tournament is off" email
-- goes first) and those whose line's purchase has no CHIP id
-- (claim_refund_fire would refuse them; they show on the stuck list), and
-- those whose line was charged back.
CREATE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  refund_id     integer,
  tournament_id uuid,
  created_at    timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, t.id, rf.created_at
  FROM refunds rf
  JOIN payments p          ON p.id = rf.payment_id
  JOIN tournaments t       ON t.id = p.tournament_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
   AND a.status = 'paid'
   AND a.chip_purchase_id IS NOT NULL
  WHERE (t.status = 'cancelled' OR rf.reason IN ('tournament_rescheduled', 'duplicate_payment'))
    AND rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND rf.last_fired_at IS NULL
    AND rf.created_at <= now() - p_min_age
    AND NOT is_payment_charged_back(rf.payment_id)
  ORDER BY rf.created_at, rf.id
  LIMIT p_limit;
$$;

REVOKE EXECUTE ON FUNCTION list_unfired_cancellation_refunds(interval, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_unfired_cancellation_refunds(interval, integer) TO service_role;

-- Called immediately before the app asks CHIP to refund, by the sweep and
-- the ops re-fire (#497): locks the refund, re-checks it and stamps
-- last_fired_at in one step, so two callers can't both reach CHIP.
-- Refuses, without stamping: 'not_found'; 'settled' (processed or has a
-- CHIP refund id); 'in_flight' (not refund_fire_due); 'charged_back' (the
-- payer's bank already returned the money); 'no_purchase' (its
-- line's checkout attempt isn't paid or has no CHIP purchase id).
-- One purchase may pay for several lines (#506) and a refund returns its
-- own line only, so a claim hands back the line's amount, the purchase
-- total, and what the ledger already shows refunded from that purchase
-- through other refunds: the caller sends a partial refund and can tell
-- whether CHIP already holds this one.
CREATE FUNCTION claim_refund_fire(
  p_refund_id integer,
  p_min_age   interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund   refunds;
  v_line     payments;
  v_attempt  checkout_attempts;
  v_refunded integer;
BEGIN
  SELECT * INTO v_refund FROM refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_refund.processed_at IS NOT NULL OR v_refund.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_refund.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  IF is_payment_charged_back(v_refund.payment_id) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'charged_back');
  END IF;

  SELECT * INTO v_line FROM payments WHERE id = v_refund.payment_id;
  SELECT * INTO v_attempt FROM checkout_attempts WHERE id = v_line.checkout_attempt_id;
  IF v_attempt.status IS DISTINCT FROM 'paid' OR v_attempt.chip_purchase_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  SELECT COALESCE(-SUM(l.amount_cents), 0)::integer INTO v_refunded
  FROM ledger l
  JOIN payments p ON p.id = l.payment_id
  WHERE l.type = 'refund'
    AND p.checkout_attempt_id = v_attempt.id
    AND l.refund_id <> v_refund.id;

  UPDATE refunds SET last_fired_at = now() WHERE id = p_refund_id;

  RETURN jsonb_build_object(
    'claimed',                   true,
    'original_chip_purchase_id', v_attempt.chip_purchase_id,
    'refund_amount_cents',       v_line.gross_amount_cents,
    'purchase_total_cents',      v_attempt.total_gross_cents,
    'already_refunded_cents',    v_refunded
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_refund_fire(integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_refund_fire(integer, interval) TO service_role;

-- Every refund still owed and due a re-fire (refund_fire_due), for the
-- admin "Stuck refunds" page and dashboard count, oldest first. A never-
-- fired refund counts only once queued p_min_age ago (the sweep sends new
-- ones). original_chip_purchase_id is NULL when its line's purchase can't
-- be refunded through CHIP (claim_refund_fire says 'no_purchase'). One
-- whose line was charged back isn't owed, so it isn't listed. The
-- payer is the checkout attempt's account; the name is its own player's.
CREATE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  refund_id                 integer,
  registration_id           uuid,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  amount_cents              integer,
  created_at                timestamptz,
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
         NULLIF(btrim(concat_ws(' ', pl.first_name, pl.last_name)), ''),
         u.email,
         p.gross_amount_cents, rf.created_at, rf.last_fired_at, rf.failed_at,
         CASE WHEN a.status = 'paid' THEN a.chip_purchase_id END
  FROM refunds rf
  JOIN payments p          ON p.id = rf.payment_id
  JOIN tournaments t       ON t.id = p.tournament_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  LEFT JOIN users u        ON u.id = a.payer_user_id
  LEFT JOIN players pl     ON pl.user_id = a.payer_user_id
  WHERE rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND refund_fire_due(rf.last_fired_at, p_min_age)
    AND (rf.last_fired_at IS NOT NULL OR rf.created_at <= now() - p_min_age)
    AND NOT is_payment_charged_back(rf.payment_id)
  ORDER BY rf.created_at, rf.id;
$$;

REVOKE EXECUTE ON FUNCTION list_stuck_refunds(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_stuck_refunds(interval) TO service_role;

-- Settles a refund from CHIP's answer. Paid: books a refund entry on the
-- ledger against the refund's own line, for the line's gross amount, and
-- stamps processed_at at the same instant (trg_refunds_booked holds the
-- two together). An already processed refund is an idempotent no-op.
-- Failed: keeps CHIP's refund id for tracing and stamps failed_at, leaving
-- the refund owed so a retry can re-fire it.
CREATE FUNCTION settle_refund(
  p_refund_id      integer,
  p_chip_refund_id varchar(255),
  p_paid           boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund  refunds;
  v_line    payments;
  v_attempt checkout_attempts;
  v_org_id  uuid;
  v_now     timestamptz := now();
BEGIN
  SELECT * INTO v_refund FROM refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund % not found', p_refund_id USING ERRCODE = 'P0002';
  END IF;

  IF v_refund.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'refund_id',         v_refund.id,
      'registration_id',   v_refund.registration_id,
      'already_processed', true,
      'settled',           true,
      'newly_settled',     false,
      'newly_failed',      false
    );
  END IF;

  IF p_paid THEN
    SELECT * INTO v_line FROM payments WHERE id = v_refund.payment_id;
    SELECT * INTO v_attempt FROM checkout_attempts WHERE id = v_line.checkout_attempt_id;
    SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_line.tournament_id;

    INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payment_id, refund_id, created_at)
    VALUES ('refund', -v_line.gross_amount_cents, v_attempt.currency, v_line.tournament_id, v_org_id,
            v_line.id, v_refund.id, v_now);

    UPDATE refunds
    SET chip_refund_id = p_chip_refund_id,
        processed_at   = v_now
    WHERE id = p_refund_id;
  ELSE
    UPDATE refunds
    SET chip_refund_id = COALESCE(p_chip_refund_id, chip_refund_id),
        failed_at      = COALESCE(failed_at, v_now)
    WHERE id = p_refund_id;
  END IF;

  RETURN jsonb_build_object(
    'refund_id',         v_refund.id,
    'registration_id',   v_refund.registration_id,
    'already_processed', false,
    'settled',           p_paid,
    'newly_settled',     p_paid,
    'newly_failed',      NOT p_paid AND v_refund.failed_at IS NULL
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean) TO service_role;

-- Records a refund made in the CHIP dashboard (#498), idempotent by CHIP
-- refund id. Matches the amount to the purchase's lines still standing (not
-- yet refunded): all of them when it is
-- their total, else the first of exactly that amount. Each matched line
-- gets a 'chip_dashboard' refund pinned to it, settled at once (a refund
-- entry on the ledger). An amount matching neither records nothing and is
-- reported 'unmatched' for ops.
CREATE FUNCTION record_out_of_band_refund(
  p_chip_purchase_id varchar(255),
  p_chip_refund_id   varchar(255),
  p_amount_cents     integer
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
  v_refund_ids integer[] := '{}';
  v_regs       uuid[] := '{}';
  v_line       payments;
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

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, p.gross_amount_cents
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND p.gross_amount_cents > 0
        AND NOT EXISTS (SELECT 1 FROM refunds rf WHERE rf.payment_id = p.id)
    )
    SELECT COALESCE(SUM(l.gross_amount_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
    FROM lines l;
  END IF;

  IF p_amount_cents IS NOT NULL AND v_remaining > 0 AND p_amount_cents = v_remaining THEN
    v_targets := v_all;
  ELSIF v_one IS NOT NULL THEN
    v_targets := ARRAY[v_one];
  END IF;

  IF v_targets IS NULL THEN
    RETURN jsonb_build_object(
      'recorded',         false,
      'reason',           'unmatched',
      'tournament_id',    v_attempt.tournament_id,
      'refundable_cents', COALESCE(v_remaining, 0)
    );
  END IF;

  FOR v_line IN SELECT * FROM payments WHERE id = ANY (v_targets) ORDER BY id LOOP
    INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES (v_line.registration_id, v_line.id, 'chip_dashboard')
    RETURNING id INTO v_refund_id;

    PERFORM settle_refund(v_refund_id, p_chip_refund_id, true);

    v_refund_ids := v_refund_ids || v_refund_id;
    v_regs := v_regs || v_line.registration_id;
  END LOOP;

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_regs),
    'amount_cents',     p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer) TO service_role;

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
        SELECT SUM(p.gross_amount_cents)
        FROM refunds rf
        JOIN payments p ON p.id = rf.payment_id
        WHERE p.tournament_id = p_tournament_id
          AND rf.processed_at IS NULL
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
CREATE FUNCTION settle_payout(
  p_payout_id                uuid,
  p_chip_send_instruction_id bigint,
  p_paid                     boolean,
  p_amount_cents             integer DEFAULT NULL,
  p_receipt_url              text DEFAULT NULL,
  p_failure_reason           text DEFAULT NULL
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

  v_instruction := COALESCE(p_chip_send_instruction_id, v_payout.chip_send_instruction_id);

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

    UPDATE payouts
    SET status                   = 'paid',
        chip_send_instruction_id = v_instruction,
        chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
        failure_reason           = NULL,
        processed_at             = now(),
        -- A retry stopped above no longer holds the slot; this payout does.
        superseded_by            = CASE WHEN v_retry_was = 'pending' THEN NULL ELSE superseded_by END
    WHERE id = p_payout_id;
  ELSE
    UPDATE payouts
    SET status                   = 'failed',
        chip_send_instruction_id = v_instruction,
        failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
        processed_at             = now()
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

-- trg_refunds_booked, at commit: a refund's processed_at is set exactly
-- when a refund entry on the ledger points at it, and that entry is for the
-- refund's own line and was booked at processed_at.
CREATE FUNCTION check_refund_booked()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_refund_id integer;
  v_refund    refunds;
  v_entry     ledger;
BEGIN
  IF TG_TABLE_NAME = 'ledger' THEN
    IF NEW.type <> 'refund' THEN
      RETURN NULL;
    END IF;
    v_refund_id := NEW.refund_id;
  ELSE
    v_refund_id := NEW.id;
  END IF;

  SELECT * INTO v_refund FROM refunds WHERE id = v_refund_id;
  SELECT * INTO v_entry FROM ledger WHERE type = 'refund' AND refund_id = v_refund_id;

  IF (v_refund.processed_at IS NOT NULL) <> (v_entry.id IS NOT NULL)
     OR (v_entry.id IS NOT NULL
         AND (v_entry.payment_id <> v_refund.payment_id OR v_entry.created_at <> v_refund.processed_at)) THEN
    RAISE EXCEPTION 'REFUND_NOT_BOOKED: refund % must be processed exactly when a refund entry for its line is booked at processed_at', v_refund_id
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
