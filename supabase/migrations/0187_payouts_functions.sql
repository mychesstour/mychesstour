-- =============================================================================
-- payouts: functions (#1118)
-- available_payout_cents reads tournament_payout_summary and
-- request_early_payout / review_payout_request / queue_payout call
-- early_payout_cap, both with ledger (#1119); PL/pgSQL resolves them when
-- they run.
-- =============================================================================

-- Who a tournament's payout goes to: its accepted beneficiary, or the
-- organizing organization (also when an accepted beneficiary was deleted:
-- its id goes back to NULL while beneficiary_accepted_at stays).
CREATE FUNCTION tournament_payout_recipient(p_tournament_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN d.beneficiary_accepted_at IS NOT NULL AND d.beneficiary_organization_id IS NOT NULL
             THEN d.beneficiary_organization_id
           ELSE t.organization_id
         END
  FROM tournaments t
  LEFT JOIN tournament_details d ON d.tournament_id = t.id
  WHERE t.id = p_tournament_id;
$$;

REVOKE EXECUTE ON FUNCTION tournament_payout_recipient(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tournament_payout_recipient(uuid) TO service_role;

-- Why money cannot be sent to an organization right now, or NULL:
--   organization_not_approved   missing, deleted or never approved
--   agreement_not_current       hasn't accepted the current organizer agreement
--   bank_account_not_verified   no active verified account registered with CHIP
CREATE FUNCTION payout_recipient_problem(p_org_id uuid)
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

REVOKE EXECUTE ON FUNCTION payout_recipient_problem(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION payout_recipient_problem(uuid) TO service_role;

-- Why no money may leave for this tournament right now, or NULL if it may:
-- cancelled, a cancellation or reschedule under way, a player refund still
-- unsettled (unless its line was charged back, when it is never sent), or an
-- open chargeback. Checked when a payout is queued and
-- again just before it is sent, because a payout can wait days for budget.
CREATE FUNCTION tournament_payout_block_reason(p_tournament_id uuid)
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
      JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
      JOIN registrations r ON r.id = rf.registration_id
      WHERE r.tournament_id = p_tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(rf.payment_id)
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

REVOKE EXECUTE ON FUNCTION tournament_payout_block_reason(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tournament_payout_block_reason(uuid) TO service_role;

-- How much may leave for a tournament right now, for every call site:
--   net_payout_cents - live payouts - pending early payout requests
-- net_payout_cents (tournament_payout_summary) nets refunds, chargebacks and
-- paid payouts from the ledger, but can't see a payout queued or sent and
-- not yet settled, nor a request awaiting review that has reserved its
-- amount. p_exclude_payout_id / p_exclude_request_id let a payout or a
-- request ask "how much is available to me".
CREATE FUNCTION available_payout_cents(
  p_tournament_id      uuid,
  p_exclude_payout_id  uuid DEFAULT NULL,
  p_exclude_request_id integer DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN GREATEST(
    0,
    COALESCE((
      SELECT SUM(s.net_payout_cents)
      FROM tournament_payout_summary s
      WHERE s.tournament_id = p_tournament_id
    ), 0)
    - COALESCE((
      SELECT SUM(p.amount_cents)
      FROM payouts p
      WHERE p.tournament_id = p_tournament_id
        AND p.status IN ('pending', 'processing')
        AND p.id IS DISTINCT FROM p_exclude_payout_id
    ), 0)
    - COALESCE((
      SELECT SUM(r.amount_cents)
      FROM early_payout_requests r
      WHERE r.tournament_id = p_tournament_id
        AND r.status = 'pending'
        AND r.id IS DISTINCT FROM p_exclude_request_id
    ), 0)
  )::integer;
END;
$$;

REVOKE EXECUTE ON FUNCTION available_payout_cents(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION available_payout_cents(uuid, uuid, integer) TO service_role;

-- Business documents past their retention, to delete (cron): every document
-- of an organization soft-deleted at least 6 months ago (30 days if it never
-- published a tournament), or whose latest application was rejected at least
-- 30 days ago, whichever came first, unless a payout to or for it hasn't
-- settled yet or one of its tournaments has an open chargeback. Sending a rejected application
-- again makes the latest one pending, which stops the 30 days. The caller
-- removes the storage objects, then the rows.
CREATE FUNCTION organization_documents_due_for_purge(
  p_limit integer DEFAULT 20,
  p_now   timestamptz DEFAULT now()
)
RETURNS TABLE (
  organization_id uuid,
  document_id     uuid,
  storage_path    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT o.id
    FROM organizations o
    LEFT JOIN LATERAL (
      SELECT a.status, a.reviewed_at
      FROM organization_applications a
      WHERE a.organization_id = o.id
      ORDER BY a.submitted_at DESC, a.id DESC
      LIMIT 1
    ) latest ON true
    -- LEAST ignores NULLs, so an organization with neither date is never due.
    CROSS JOIN LATERAL (
      SELECT LEAST(
        o.deleted_at + CASE
          WHEN EXISTS (
            SELECT 1 FROM tournaments t
            WHERE t.organization_id = o.id AND t.published_at IS NOT NULL
          ) THEN interval '6 months'
          ELSE interval '30 days'
        END,
        CASE WHEN latest.status = 'rejected' THEN latest.reviewed_at + interval '30 days' END
      ) AS due_at
    ) retention
    WHERE retention.due_at <= p_now
      AND EXISTS (SELECT 1 FROM organization_documents d WHERE d.organization_id = o.id)
      AND NOT EXISTS (
        SELECT 1
        FROM payouts p
        JOIN tournaments t ON t.id = p.tournament_id
        WHERE (t.organization_id = o.id OR p.recipient_org_id = o.id)
          AND p.processed_at IS NULL
      )
      AND NOT EXISTS (
        SELECT 1
        FROM chargebacks cb
        JOIN tournaments t ON t.id = cb.tournament_id
        WHERE t.organization_id = o.id AND cb.status = 'open'
      )
    ORDER BY retention.due_at, o.id
    LIMIT GREATEST(p_limit, 0)
  )
  SELECT d.organization_id, d.id, d.storage_path::text
  FROM organization_documents d
  JOIN due ON due.id = d.organization_id
  ORDER BY d.organization_id, d.id;
$$;

REVOKE EXECUTE ON FUNCTION organization_documents_due_for_purge(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION organization_documents_due_for_purge(integer, timestamptz) TO service_role;

-- An organizer asks to be paid part of a tournament's net revenue early.
-- Writes an early_payout_requests row in the lowest free slot, which
-- reserves its amount while it awaits review; no money moves until an admin
-- approves it (review_payout_request). payout.request covers only this.
CREATE FUNCTION request_early_payout(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_amount_cents  integer,
  p_reason        text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_problem    text;
  v_cap        integer;
  v_seq        smallint;
  v_id         integer;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: the amount must be a positive number of cents'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: a reason is required' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.organization_id, 'payout.request', 'PAYOUT_FORBIDDEN');

  v_problem := early_payout_problem(p_tournament_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
  END IF;
  SELECT c.cap_cents INTO v_cap FROM early_payout_cap(p_tournament_id) c;
  IF p_amount_cents > v_cap THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',
      p_amount_cents, v_cap
      USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents requested, the minimum is %',
      p_amount_cents, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;

  -- early_payout_problem has already refused when both slots are held.
  SELECT s INTO v_seq
  FROM generate_series(1, 2) s
  WHERE NOT EXISTS (
    SELECT 1 FROM early_payout_requests r
    WHERE r.tournament_id = p_tournament_id
      AND r.status <> 'rejected'
      AND r.request_seq = s
  )
  ORDER BY s
  LIMIT 1;

  INSERT INTO early_payout_requests (tournament_id, request_seq, amount_cents, reason, requested_by)
  VALUES (p_tournament_id, v_seq, p_amount_cents, btrim(p_reason), p_user_id)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION request_early_payout(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION request_early_payout(uuid, uuid, integer, text) TO service_role;

-- A platform admin approves or rejects an early payout request. A missing
-- one is P0002, one already reviewed P0001 (PAYOUT_ALREADY_REVIEWED).
-- Approve re-runs every check request_early_payout made, because days may
-- have passed, with the request's own slot and reservation excluded; a
-- refusal raises the same sentinels and leaves the request pending, so the
-- admin can reject it with a note instead. Approval creates the request's
-- payouts row, the transfer, to the organizer's current verified account,
-- and moves no money: the route sends it afterwards. Locks the tournament
-- before the request, the same order as request_early_payout.
CREATE FUNCTION review_payout_request(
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
  v_tournament_id uuid;
  v_org_id        uuid;
  v_request       early_payout_requests;
  v_problem       text;
  v_cap           integer;
  v_bank_id       uuid;
  v_payout_id     uuid;
  v_new_status    approval_status;
  v_note          text := NULLIF(btrim(p_review_note), '');
  v_reviewed_at   timestamptz := now();
BEGIN
  PERFORM assert_global_permission(p_reviewer_id, 'platform.payout.review');
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'a review note is required to reject' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM early_payout_requests WHERE id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'early payout request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_request FROM early_payout_requests WHERE id = p_request_id FOR UPDATE;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'PAYOUT_ALREADY_REVIEWED: early payout request % already reviewed', p_request_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    v_problem := early_payout_problem(v_tournament_id, p_request_id);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
    END IF;

    SELECT c.cap_cents INTO v_cap FROM early_payout_cap(v_tournament_id, p_request_id) c;
    IF v_request.amount_cents > v_cap THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',
        v_request.amount_cents, v_cap
        USING ERRCODE = 'P0001';
    END IF;

    -- early_payout_problem guarantees there is one.
    SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_org_id AND b.is_active AND b.status = 'verified';

    v_new_status := 'approved';
    UPDATE early_payout_requests
    SET status      = v_new_status,
        reviewed_by = p_reviewer_id,
        reviewed_at = v_reviewed_at,
        review_note = v_note
    WHERE id = p_request_id;

    INSERT INTO payouts (
      tournament_id, recipient_org_id, recipient_org_bank_acc_id,
      early_payout_request_id, amount_cents, requested_by
    ) VALUES (
      v_tournament_id, v_org_id, v_bank_id,
      p_request_id, v_request.amount_cents, p_reviewer_id
    )
    RETURNING id INTO v_payout_id;
  ELSE
    v_new_status := 'rejected';
    UPDATE early_payout_requests
    SET status      = v_new_status,
        reviewed_by = p_reviewer_id,
        reviewed_at = v_reviewed_at,
        review_note = v_note
    WHERE id = p_request_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_request.id,
    'tournament_id',   v_tournament_id,
    'organization_id', v_org_id,
    'amount_cents',    v_request.amount_cents,
    'status',          v_new_status,
    'payout_id',       v_payout_id,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION review_payout_request(integer, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION review_payout_request(integer, uuid, text, text) TO service_role;

-- Closes every early payout request still pending once its tournament has
-- ended: nobody can approve it any more (tournament_ended), and its amount
-- would stay out of the automatic payout. The daily payout run calls it
-- before the sweep and emails the organizer. A closed request is a rejected
-- one with no reviewer and the note below. A cancelled tournament has no
-- automatic payout, so its requests are left to an admin. Returns the
-- requests it closed.
CREATE FUNCTION close_unreviewed_early_payout_requests()
RETURNS SETOF integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Mirrors EARLY_PAYOUT_CLOSED_NOTE in src/services/payouts/constants.ts.
  c_note CONSTANT text := 'The tournament ended before this request was reviewed.';
  v_due  record;
BEGIN
  FOR v_due IN
    SELECT r.id, r.tournament_id
    FROM early_payout_requests r
    JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.status = 'pending'
      AND t.status = 'published'
      AND tournament_end_instant(t.id) <= now()
    ORDER BY r.id
  LOOP
    -- Tournament first, then the request: a review, a cancellation or a
    -- change of dates may have got there first, so all are checked again
    -- under the lock.
    PERFORM 1 FROM tournaments
    WHERE id = v_due.tournament_id AND status = 'published'
    FOR UPDATE;
    CONTINUE WHEN NOT FOUND;

    UPDATE early_payout_requests
    SET status      = 'rejected',
        reviewed_at = now(),
        review_note = c_note
    WHERE id = v_due.id
      AND status = 'pending'
      AND tournament_end_instant(tournament_id) <= now();

    IF FOUND THEN
      RETURN NEXT v_due.id;
    END IF;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION close_unreviewed_early_payout_requests() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION close_unreviewed_early_payout_requests() TO service_role;

-- Creates the payout row that reserves the money before it is sent, under
-- the tournament lock. Returns its id, or NULL when an automatic payout is
-- already live.
--   p_early_payout_request_id NULL: the automatic payout, once the
--     tournament has ended, to its recipient, of p_amount_cents or all that
--     is available. A paid automatic payout doesn't stop another: what is
--     left is a top-up.
--   otherwise: the retry of an approved early payout request whose transfer
--     failed, without a new review. early_payout_problem and the cap run
--     again (the request's own slot and reservation excluded), and it sends
--     at most the request's amount, less when the cap has dropped since.
-- The payout cron queues with no actor; an admin's call names the admin
-- (platform.payout.queue).
CREATE FUNCTION queue_payout(
  p_tournament_id           uuid,
  p_amount_cents            integer,
  p_requested_by            uuid,
  p_early_payout_request_id integer DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_request    early_payout_requests;
  v_blocked    text;
  v_recipient  uuid;
  v_problem    text;
  v_bank_id    uuid;
  v_available  integer;
  v_amount     integer;
  v_id         uuid;
BEGIN
  IF p_requested_by IS NOT NULL THEN
    PERFORM assert_global_permission(p_requested_by, 'platform.payout.queue');
  END IF;
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF p_early_payout_request_id IS NOT NULL THEN
    SELECT * INTO v_request
    FROM early_payout_requests
    WHERE id = p_early_payout_request_id AND tournament_id = p_tournament_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'early payout request % not found for tournament %', p_early_payout_request_id, p_tournament_id
        USING ERRCODE = 'P0002';
    END IF;
    IF v_request.status <> 'approved' THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: request_not_approved' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM payouts p
               WHERE p.early_payout_request_id = p_early_payout_request_id
                 AND p.status <> 'failed') THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: request_already_paid_or_in_flight' USING ERRCODE = 'P0001';
    END IF;

    v_problem := early_payout_problem(p_tournament_id, p_early_payout_request_id);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
    END IF;

    SELECT LEAST(v_request.amount_cents, c.cap_cents, COALESCE(p_amount_cents, v_request.amount_cents))
    INTO v_amount
    FROM early_payout_cap(p_tournament_id, p_early_payout_request_id) c;
    IF v_amount < c_min_payout_cents THEN
      RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents is payable, the minimum is %',
        v_amount, c_min_payout_cents
        USING ERRCODE = 'P0001';
    END IF;

    v_recipient := v_tournament.organization_id;
    SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_recipient AND b.is_active AND b.status = 'verified';

    INSERT INTO payouts (
      tournament_id, recipient_org_id, recipient_org_bank_acc_id,
      early_payout_request_id, amount_cents, requested_by
    ) VALUES (
      p_tournament_id, v_recipient, v_bank_id,
      p_early_payout_request_id, v_amount, p_requested_by
    )
    RETURNING id INTO v_id;

    UPDATE payouts
    SET superseded_by = v_id
    WHERE early_payout_request_id = p_early_payout_request_id
      AND status = 'failed'
      AND superseded_by IS NULL;

    RETURN v_id;
  END IF;

  v_blocked := tournament_payout_block_reason(p_tournament_id);
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: %', v_blocked USING ERRCODE = 'P0001';
  END IF;

  -- The full payout waits for the end; money before it is an early payout.
  IF tournament_end_instant(p_tournament_id) > now() THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: tournament_not_ended' USING ERRCODE = 'P0001';
  END IF;

  -- Checked before the amount: with an automatic payout in progress,
  -- "already queued" is the true answer, not "below the minimum".
  IF EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.early_payout_request_id IS NULL
      AND p.status IN ('pending', 'processing')
  ) THEN
    RETURN NULL;
  END IF;

  v_recipient := tournament_payout_recipient(p_tournament_id);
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

  INSERT INTO payouts (tournament_id, recipient_org_id, recipient_org_bank_acc_id, amount_cents, requested_by)
  VALUES (p_tournament_id, v_recipient, v_bank_id, v_amount, p_requested_by)
  ON CONFLICT (tournament_id)
    WHERE (early_payout_request_id IS NULL) AND (status IN ('pending', 'processing'))
    DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE payouts
  SET superseded_by = v_id
  WHERE tournament_id = p_tournament_id
    AND early_payout_request_id IS NULL
    AND status = 'failed'
    AND superseded_by IS NULL;

  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION queue_payout(uuid, integer, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION queue_payout(uuid, integer, uuid, integer) TO service_role;

-- executePayout calls this immediately before it asks CHIP for the
-- transfer: it re-checks the blocks and moves the row from pending to
-- processing in one step, under the same tournament lock
-- review_tournament_cancellation takes, so a cancellation and a send can't
-- both go ahead. 'processing' with no gateway_payout_id means CHIP
-- may or may not have the instruction; executePayout resumes by sending
-- again, and the reference dedupes it.
-- Returns NULL once claimed, else a tournament_payout_block_reason code or
-- 'not_claimable' (missing, settled or already claimed).
CREATE FUNCTION claim_payout_send(p_payout_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_payout        payouts;
  v_block         text;
BEGIN
  SELECT tournament_id INTO v_tournament_id FROM payouts WHERE id = p_payout_id;
  IF NOT FOUND THEN
    RETURN 'not_claimable';
  END IF;

  -- Tournament first, then the payout: the lock order every payout function uses.
  PERFORM 1 FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  IF v_payout.processed_at IS NOT NULL OR v_payout.status <> 'pending' THEN
    RETURN 'not_claimable';
  END IF;

  v_block := tournament_payout_block_reason(v_tournament_id);
  IF v_block IS NOT NULL THEN
    RETURN v_block;
  END IF;

  UPDATE payouts SET status = 'processing', sent_at = now() WHERE id = p_payout_id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_payout_send(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_payout_send(uuid) TO service_role;

-- What a platform admin could pay out by hand right now: published
-- tournaments with at least the minimum available and no live automatic
-- payout. Anything in the way is returned rather than filtered out, so the
-- admin can see why it can't be paid; a tournament that hasn't ended is
-- listed with tournament_not_ended.
CREATE FUNCTION list_admin_payout_candidates()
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
           tournament_payout_recipient(t.id) AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = t.id
          AND p.early_payout_request_id IS NULL
          AND p.status IN ('pending', 'processing')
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

REVOKE EXECUTE ON FUNCTION list_admin_payout_candidates() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_admin_payout_candidates() TO service_role;

-- How many automatic payouts of a tournament have failed in a row at one bank
-- account: those sent to it (sent_at; a payout stopped before the send says
-- nothing about the account) since the last one that was paid into it.
CREATE FUNCTION payout_failures_in_a_row(
  p_tournament_id uuid,
  p_bank_acc_id   uuid
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::integer
  FROM payouts f
  WHERE f.tournament_id = p_tournament_id
    AND f.recipient_org_bank_acc_id = p_bank_acc_id
    AND f.early_payout_request_id IS NULL
    AND f.status = 'failed'
    AND f.sent_at IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM payouts p
      WHERE p.tournament_id = f.tournament_id
        AND p.recipient_org_bank_acc_id = f.recipient_org_bank_acc_id
        AND p.status = 'paid'
        AND p.processed_at >= f.processed_at
    );
$$;

REVOKE EXECUTE ON FUNCTION payout_failures_in_a_row(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION payout_failures_in_a_row(uuid, uuid) TO service_role;

-- Tournaments due their automatic payout (payout cron): ended at least
-- p_hold_days ago, nothing blocking, recipient eligible, no payout live, at
-- least p_min_cents available, and fewer than p_max_failures in a row at the
-- recipient's current bank account. A tournament left out for its failures
-- comes back with a new account, or once a payout an admin queues is paid.
CREATE FUNCTION list_payable_tournaments(
  p_hold_days    integer,
  p_min_cents    integer,
  p_as_of        timestamptz DEFAULT now(),
  p_max_failures integer DEFAULT 3
)
RETURNS TABLE (
  tournament_id             uuid,
  tournament_name           varchar(255),
  recipient_organization_id uuid,
  end_instant               timestamptz,
  available_cents           integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ended AS (
    SELECT t.id,
           t.name,
           tournament_end_instant(t.id) AS end_instant,
           tournament_payout_recipient(t.id) AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
  ),
  candidates AS (
    SELECT e.*, available_payout_cents(e.id) AS available
    FROM ended e
    WHERE e.end_instant + make_interval(days => p_hold_days) <= p_as_of
      AND tournament_payout_block_reason(e.id) IS NULL
      AND payout_recipient_problem(e.recipient_id) IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = e.id
          AND p.status IN ('pending', 'processing')
      )
      AND NOT EXISTS (
        SELECT 1 FROM organization_bank_accounts b
        WHERE b.organization_id = e.recipient_id
          AND b.is_active
          AND payout_failures_in_a_row(e.id, b.id) >= p_max_failures
      )
  )
  SELECT c.id, c.name, c.recipient_id, c.end_instant, c.available
  FROM candidates c
  WHERE c.available >= p_min_cents
  ORDER BY c.end_instant, c.id;
$$;

REVOKE EXECUTE ON FUNCTION list_payable_tournaments(integer, integer, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_payable_tournaments(integer, integer, timestamptz, integer) TO service_role;

-- trg_payouts_early_request: an early payout's request is approved, and the
-- transfer sends at most the request's amount.
CREATE FUNCTION check_payout_early_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.early_payout_request_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM early_payout_requests r
    WHERE r.id = NEW.early_payout_request_id
      AND r.status = 'approved'
      AND NEW.amount_cents <= r.amount_cents
  ) THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_NOT_APPROVED: payout % needs an approved request % of at least % cents',
      NEW.id, NEW.early_payout_request_id, NEW.amount_cents
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_payout_early_request() FROM PUBLIC, anon, authenticated;
