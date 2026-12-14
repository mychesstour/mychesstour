-- Money out: late paid sends are booked, no payouts before the end, the
-- rescheduled deadline in venue time (#1004, from the third #861 review)
--
-- A late 'paid' on a failed send is booked. Real money wins, as it does for
-- registrations: CHIP has moved the money, so the ledger must say so.
--   * settle_payout on a 'failed' payout that CHIP reports paid flips it to
--     'paid', books its organizer_payout ledger row and sets
--     settled_amount_cents. If the payout was retried (superseded_by), the
--     retry is no longer needed: one still awaiting review is rejected (with
--     a reason saying so), and one approved but not sent is failed with
--     failure_reason 'superseded_by_late_paid'. A retry already being sent (or sent) is left
--     alone and reported (retry_status) so the admins can recover the second
--     transfer. chk_payout_superseded_failed now lets a superseded payout be
--     'paid'; uniq_early_payout_seq_per_tournament leaves such a payout out,
--     so it doesn't collide with its retry's request_seq.
--   * settle_prize_award does the same. A failed award is re-entered as a new
--     award rather than linked, so the "retry" is the live award for the same
--     tournament, payee, category and place. When that award is already being
--     sent or has been paid, the late one can't be booked as a second live
--     award (uniq_live_prize_award); it is reported (booked = false) for the
--     admins to reconcile. A forfeited award was never sent and is never
--     booked.
--
-- queue_payout refuses while the tournament hasn't ended
-- (PAYOUT_BLOCKED: tournament_not_ended), and list_admin_payout_candidates
-- gives that as the block_reason: early money goes through
-- request_early_payout and its review. Its p_kind parameter, which accepted
-- only 'automatic', is dropped.
--
-- review_tournament_reschedule clamps the shifted registration deadline to
-- midnight at the venue on the new start date
-- (new_start_date::timestamp AT TIME ZONE timezone), as the #988 CHECK does,
-- not to midnight in the session's time zone.
--
-- Comments outside function bodies in the base migrations that are now wrong
-- (fixed at the next flatten; base migrations are append-only):
--   * 006 settle_payout / settle_prize_award headers: the 'send_' prefix on
--     payments.chip_transaction_id (#957 removed the column) and "as in
--     settle_registration_payment" (a test helper since #1003); the
--     settle_payout header says a late paid on a failed payout isn't booked.
--   * 006 settle_prize_funding header, 003 (paid-fields guard, prize-pool
--     guard) and 004 (privileges note) name the #506 wrappers.
--   * 006 tournament_end_instant: schedules are "planned, not built"; they
--     shipped in #524 and the function reads them.
--   * 006 prize-pool header: leftovers are returned "by hand";
--     queue_prize_pool_return does it (#610).
--   * payouts.superseded_by's CHECK comment in 001 ("only a failed payout is
--     superseded").

-- =============================================
-- A SUPERSEDED PAYOUT MAY BE PAID
-- =============================================
ALTER TABLE payouts DROP CONSTRAINT chk_payout_superseded_failed;
ALTER TABLE payouts ADD CONSTRAINT chk_payout_superseded_failed
  CHECK (superseded_by IS NULL OR status IN ('failed', 'paid'));

-- A payout paid after it was retried shares its request_seq with the retry;
-- the retry holds the slot.
DROP INDEX uniq_early_payout_seq_per_tournament;
CREATE UNIQUE INDEX uniq_early_payout_seq_per_tournament
  ON payouts (tournament_id, request_seq)
  WHERE kind = 'early' AND approval <> 'rejected' AND status <> 'failed' AND superseded_by IS NULL;

CREATE OR REPLACE FUNCTION public.settle_payout(p_payout_id uuid, p_chip_send_instruction_id bigint, p_paid boolean, p_amount_cents integer DEFAULT NULL::integer, p_receipt_url text DEFAULT NULL::text, p_failure_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_payout      payouts;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_payout boolean := false;
  v_late        boolean := false;
  v_retry       payouts;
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

    -- CHIP sent it after all. Book it, and stop a retry that hasn't gone out.
    v_late := true;
    IF v_payout.superseded_by IS NOT NULL THEN
      SELECT * INTO v_retry FROM payouts WHERE id = v_payout.superseded_by FOR UPDATE;
      v_retry_was := v_retry.status;
      IF v_retry.status = 'pending' AND v_retry.approval = 'pending' THEN
        UPDATE payouts
          SET approval         = 'rejected',
              reviewed_at      = now(),
              rejection_reason = 'The earlier transfer for this payout went through after all.'
          WHERE id = v_retry.id;
      ELSIF v_retry.status = 'pending' THEN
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

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, status, paid_at
    ) VALUES (
      'organizer_payout', v_payout.tournament_id, NULL, v_payout.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE payouts
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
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
$function$;

CREATE OR REPLACE FUNCTION public.settle_prize_award(p_award_id uuid, p_chip_send_instruction_id bigint, p_paid boolean, p_amount_cents integer DEFAULT NULL::integer, p_receipt_url text DEFAULT NULL::text, p_failure_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_award       prize_awards;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_award  boolean := false;
  v_late        boolean := false;
  v_retry       prize_awards;
  v_retry_was   payout_status;
BEGIN
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.processed_at IS NOT NULL THEN
    IF NOT (p_paid AND v_award.status = 'failed') THEN
      RETURN jsonb_build_object(
        'award_id',          v_award.id,
        'tournament_id',     v_award.tournament_id,
        'already_processed', true,
        'settled',           true,
        'paid',              v_award.status = 'paid',
        'paid_after_failed', false
      );
    END IF;

    -- CHIP sent it after all. The winner may have been entered again since;
    -- that award is this one's retry.
    SELECT * INTO v_retry
    FROM prize_awards
    WHERE tournament_id = v_award.tournament_id
      AND category = v_award.category
      AND COALESCE(place, '') = COALESCE(v_award.place, '')
      AND player_id IS NOT DISTINCT FROM v_award.player_id
      AND id <> v_award.id
      AND approval <> 'rejected'
      AND status <> 'failed'
    FOR UPDATE;
    v_retry_was := v_retry.status;

    -- A forfeited award was never sent, and a retry already sent or paid
    -- holds the live slot: neither can be booked here.
    IF v_award.forfeited_at IS NOT NULL OR v_retry.status IN ('processing', 'paid') THEN
      RETURN jsonb_build_object(
        'award_id',          v_award.id,
        'tournament_id',     v_award.tournament_id,
        'already_processed', true,
        'settled',           true,
        'paid',              false,
        'paid_after_failed', true,
        'booked',            false,
        'retry_award_id',    v_retry.id,
        'retry_status',      v_retry_was
      );
    END IF;

    v_late := true;
    IF v_retry.id IS NOT NULL AND v_retry.approval = 'pending' THEN
      UPDATE prize_awards
        SET approval         = 'rejected',
            reviewed_at      = now(),
            rejection_reason = 'The earlier transfer for this prize went through after all.'
        WHERE id = v_retry.id;
    ELSIF v_retry.id IS NOT NULL THEN
      UPDATE prize_awards
        SET status         = 'failed',
            failure_reason = 'superseded_by_late_paid',
            processed_at   = now()
        WHERE id = v_retry.id;
    END IF;
  END IF;

  v_instruction := COALESCE(p_chip_send_instruction_id, v_award.chip_send_instruction_id);

  IF p_paid THEN
    IF v_instruction IS NULL THEN
      RAISE EXCEPTION 'prize award % settled as paid with no send instruction id', p_award_id
        USING ERRCODE = 'P0001';
    END IF;

    v_settled := COALESCE(p_amount_cents, v_award.amount_cents);
    IF v_settled <= 0 THEN
      RAISE EXCEPTION 'prize award % settled with a non-positive amount (%)', p_award_id, v_settled
        USING ERRCODE = 'P0001';
    END IF;

    v_over_award := v_settled > available_prize_pool_cents(v_award.tournament_id, p_award_id);

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, status, paid_at
    ) VALUES (
      'player_prize', v_award.tournament_id,
      (SELECT user_id FROM player_profiles WHERE id = v_award.payee_player_id),
      v_award.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE prize_awards
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
          chip_send_instruction_id = v_instruction,
          chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
          failure_reason           = NULL,
          processed_at             = now()
      WHERE id = p_award_id;
  ELSE
    UPDATE prize_awards
      SET status                   = 'failed',
          chip_send_instruction_id = v_instruction,
          failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
          processed_at             = now()
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'award_id',          v_award.id,
    'tournament_id',     v_award.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_award',        v_over_award,
    'paid_after_failed', v_late,
    'booked',            p_paid,
    'retry_award_id',    v_retry.id,
    'retry_status',      v_retry_was
  );
END;
$function$;

DROP FUNCTION queue_payout(uuid, payout_kind, integer, uuid);

CREATE OR REPLACE FUNCTION queue_payout(p_tournament_id uuid, p_amount_cents integer, p_requested_by uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_blocked    text;
  v_recipient  uuid;
  v_problem    text;
  v_bank_id    uuid;
  v_available  integer;
  v_amount     integer;
  v_id         uuid;
BEGIN
  -- The payout sweep queues with no actor; an admin's request names the admin.
  IF p_requested_by IS NOT NULL THEN
    PERFORM assert_platform_permission(p_requested_by, 'platform.manage');
  END IF;
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  v_blocked := tournament_payout_block_reason(p_tournament_id);
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: %', v_blocked USING ERRCODE = 'P0001';
  END IF;

  -- The full payout waits for the end; money before it is an early payout,
  -- with its cap and review.
  IF tournament_end_instant(p_tournament_id) > now() THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: tournament_not_ended' USING ERRCODE = 'P0001';
  END IF;

  -- Checked before the amount: with an automatic payout in progress, "already
  -- queued" is the true answer, not "below the minimum". A paid one doesn't stop
  -- another: what is left is a top-up.
  IF EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.kind = 'automatic'
      AND p.status IN ('pending', 'processing')
  ) THEN
    RETURN NULL;
  END IF;

  v_recipient := CASE
    WHEN v_tournament.beneficiary_accepted_at IS NOT NULL
      THEN v_tournament.beneficiary_organization_id
    ELSE v_tournament.organization_id
  END;

  v_available := available_payout_cents(p_tournament_id);

  IF p_amount_cents > v_available THEN
    RAISE EXCEPTION 'PAYOUT_EXCEEDS_AVAILABLE: % cents requested, % cents is available',
      p_amount_cents, v_available
      USING ERRCODE = 'P0001';
  END IF;

  v_amount := COALESCE(p_amount_cents, v_available);

  IF v_amount < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents is payable, the minimum is %',
      v_amount, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;

  v_problem := payout_recipient_problem(v_recipient);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_RECIPIENT_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
  END IF;

  SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_recipient AND b.is_active AND b.status = 'verified';

  INSERT INTO payouts (
    tournament_id, organization_id, recipient_organization_id, bank_account_id,
    kind, amount_cents, approval, requested_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, v_recipient, v_bank_id,
    'automatic', v_amount, 'approved', p_requested_by
  )
  ON CONFLICT (tournament_id) WHERE (kind = 'automatic' AND status IN ('pending', 'processing')) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE payouts
    SET superseded_by = v_id
    WHERE tournament_id = p_tournament_id
      AND kind = 'automatic'
      AND status = 'failed'
      AND superseded_by IS NULL;

  RETURN v_id;
END;
$function$;
REVOKE EXECUTE ON FUNCTION queue_payout(uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION queue_payout(uuid, integer, uuid) TO service_role;

-- A tournament that hasn't ended is listed with the reason queue_payout gives.
CREATE OR REPLACE FUNCTION list_admin_payout_candidates()
RETURNS TABLE (
  tournament_id             uuid,
  tournament_name           varchar(255),
  end_date                  date,
  organizing_organization   varchar(255),
  recipient_organization_id uuid,
  recipient_organization    varchar(255),
  is_beneficiary            boolean,
  available_cents           integer,
  block_reason              text,
  recipient_problem         text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH candidates AS (
    SELECT t.*,
           available_payout_cents(t.id) AS available,
           CASE WHEN t.beneficiary_accepted_at IS NOT NULL
                THEN t.beneficiary_organization_id
                ELSE t.organization_id
           END AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = t.id AND p.kind = 'automatic' AND p.status IN ('pending', 'processing')
      )
  )
  SELECT
    c.id,
    c.name,
    c.end_date,
    organizer.name,
    c.recipient_id,
    recipient.name,
    c.recipient_id IS DISTINCT FROM c.organization_id,
    c.available,
    COALESCE(
      tournament_payout_block_reason(c.id),
      CASE WHEN tournament_end_instant(c.id) > now() THEN 'tournament_not_ended' END
    ),
    payout_recipient_problem(c.recipient_id)
  FROM candidates c
  LEFT JOIN organizations organizer ON organizer.id = c.organization_id
  LEFT JOIN organizations recipient ON recipient.id = c.recipient_id
  WHERE c.available >= 1000
  ORDER BY c.end_date;
$$;

CREATE OR REPLACE FUNCTION review_tournament_reschedule(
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
  v_request      tournament_reschedule_requests;
  v_tournament   tournaments;
  v_now          timestamptz := now();
  v_shift        integer;
  v_new_deadline timestamptz;
  v_choice_until timestamptz;
  v_choices      integer := 0;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');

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
    IF p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '' THEN
      RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
    END IF;

    UPDATE tournament_reschedule_requests
      SET status = 'rejected',
          reviewed_by = p_reviewer_id,
          reviewed_at = v_now,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'id', v_request.id,
      'tournament_id', v_request.tournament_id,
      'status', 'rejected',
      'reviewed_at', v_now
    );
  END IF;

  SELECT * INTO v_tournament
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;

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
  IF (v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_not_future' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.new_start_date > (v_request.old_start_date + interval '6 months')::date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_too_late' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = v_tournament.id
      AND p.type = 'organizer_payout'
      AND p.status = 'paid'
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
  IF v_new_deadline > (v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone) THEN
    v_new_deadline := v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone;
  END IF;

  PERFORM set_config('app.reschedule_tournament_id', v_tournament.id::text, true);

  UPDATE tournaments
    SET start_date = v_request.new_start_date,
        end_date = v_request.new_end_date,
        registration_deadline = v_new_deadline,
        registration_closed_at = CASE
          WHEN registration_closed_at IS NULL THEN NULL
          WHEN registration_closed_at >= registration_deadline THEN v_new_deadline
          ELSE LEAST(registration_closed_at, v_new_deadline)
        END,
        entry_fees = shift_entry_fee_validity(entry_fees, v_shift)
    WHERE id = v_tournament.id;

  PERFORM set_config('app.reschedule_tournament_id', '', true);

  v_choice_until := LEAST(
    v_now + interval '7 days',
    v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone
  );

  UPDATE tournament_reschedule_requests
    SET status = 'approved',
        reviewed_by = p_reviewer_id,
        reviewed_at = v_now,
        rejection_reason = NULL,
        choice_deadline = v_choice_until
    WHERE id = p_request_id;

  INSERT INTO tournament_reschedule_choices (request_id, registration_id)
  SELECT p_request_id, r.id
  FROM registrations r
  JOIN payments p ON p.id = r.current_payment_id
  WHERE r.tournament_id = v_tournament.id
    AND r.status = 'confirmed'
    AND p.type = 'registration'
    AND p.status = 'paid';
  GET DIAGNOSTICS v_choices = ROW_COUNT;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', 'approved',
    'reviewed_at', v_now,
    'choice_deadline', v_choice_until,
    'old_start_date', v_request.old_start_date,
    'old_end_date', v_request.old_end_date,
    'new_start_date', v_request.new_start_date,
    'new_end_date', v_request.new_end_date,
    'choices_opened', v_choices
  );
END;
$$;
