-- =============================================================================
-- The 12-month cutoff for unclaimed platform-distributed prizes (#668).
--
-- Section 9 of the Organizer Agreement and section 5 of the Terms promise that
-- a prize MY Chess Tour distributes, still unclaimed twelve months after the
-- tournament ends, is forfeited and returned to the parties who funded it.
-- Nothing enforced it: the daily run and a winner saving bank details both
-- sent any approved pending award, however old.
--
--   prize_claim_deadline(tournament)  twelve calendar months after
--     tournament_end_instant, counted in the venue's timezone, so it follows
--     the tournament-schedule seam there when that lands.
--
--   enter_prize_award, review_prize_award (approve)  refuse with
--     PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed from the deadline on.
--
--   claim_prize_award_send  returns 'claim_deadline_passed' from the deadline
--     on. It checks under the tournament lock, so neither the daily retry, a
--     late bank-details save (sendAwardsAwaitingBank) nor an admin's Retry
--     send can pay an award after the cutoff, whichever runs first. An award
--     already claimed before the deadline ('processing') finishes as usual.
--
--   forfeit_expired_prize_awards(p_now)  the daily pass. Every approved award
--     still 'pending' (never claimed) whose deadline has passed moves to
--     status 'failed' with forfeited_at, processed_at and a failure_reason.
--     That releases its reservation, so the money counts as the pool's
--     residual (available_cents) for the manual pro-rata return to funders.
--     Takes the tournament lock, then the award, the order claim takes them,
--     so a forfeit and a claim serialise. Returns what it forfeited, for the
--     admin email. p_now exists for the tests; callers pass nothing.
--
--   forfeited_at  marks a forfeited award, as withdrawn_at marks a withdrawn
--     one. Reusing 'failed' keeps every rule that already treats a failed
--     award as terminal and unreserved (the reservation sums, the live-award
--     index, the retry and send lists) without a new value in payout_status,
--     which payouts share. Entering a replacement winner is refused by the
--     deadline check.
--
--   prize_pool_position  gains forfeited_cents.
--
-- An award still awaiting review at the deadline reserves nothing and is left
-- for an admin to reject: approval is refused from then on.
-- =============================================================================

ALTER TABLE prize_awards ADD COLUMN forfeited_at timestamptz;

ALTER TABLE prize_awards ADD CONSTRAINT chk_prize_award_forfeited_shape CHECK (
  forfeited_at IS NULL
  OR (
    approval = 'approved'
    AND status = 'failed'
    AND payment_id IS NULL
    AND chip_send_instruction_id IS NULL
  )
);

COMMENT ON COLUMN prize_awards.forfeited_at IS
  'Set by forfeit_expired_prize_awards when an approved award was still unclaimed twelve months after the tournament ended (#668). The award is failed and its money is residual for the funders.';

CREATE OR REPLACE FUNCTION prize_claim_deadline(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT ((tournament_end_instant(t.id) AT TIME ZONE t.timezone) + interval '12 months')
         AT TIME ZONE t.timezone
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;

CREATE OR REPLACE FUNCTION forfeit_expired_prize_awards(p_now timestamptz DEFAULT now())
RETURNS TABLE (
  award_id      uuid,
  tournament_id uuid,
  amount_cents  integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_candidate record;
  v_award     prize_awards;
BEGIN
  FOR v_candidate IN
    SELECT a.id, a.tournament_id
      FROM prize_awards a
      WHERE a.approval = 'approved'
        AND a.status = 'pending'
        AND a.processed_at IS NULL
        AND prize_claim_deadline(a.tournament_id) <= p_now
      ORDER BY a.tournament_id, a.id
  LOOP
    PERFORM 1 FROM tournaments t WHERE t.id = v_candidate.tournament_id FOR UPDATE;
    SELECT * INTO v_award FROM prize_awards a WHERE a.id = v_candidate.id FOR UPDATE;

    CONTINUE WHEN v_award.approval <> 'approved'
               OR v_award.status <> 'pending'
               OR v_award.processed_at IS NOT NULL;

    UPDATE prize_awards a
      SET status         = 'failed',
          forfeited_at   = now(),
          processed_at   = now(),
          failure_reason = 'forfeited: unclaimed twelve months after the tournament ended'
      WHERE a.id = v_award.id;

    award_id      := v_award.id;
    tournament_id := v_award.tournament_id;
    amount_cents  := v_award.amount_cents;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- enter_prize_award: body unchanged from 006_payment_functions.sql apart from
-- the claim_deadline_passed check.
CREATE OR REPLACE FUNCTION enter_prize_award(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_category      text,
  p_place         text,
  p_amount_cents  integer,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_declared   integer;
  v_committed  integer;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'amount_cents must be positive' USING ERRCODE = '22023';
  END IF;
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') <> 'platform' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;
  -- The final round is played on end_date, so results exist from that day on.
  IF (v_tournament.end_date::timestamp AT TIME ZONE v_tournament.timezone) > now() THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF now() >= prize_claim_deadline(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.user_id = p_user_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  v_declared := declared_prize_amount_cents(v_tournament.prizes, v_category, v_place);
  IF v_declared IS NULL OR v_declared <= 0 THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.amount_cents), 0) INTO v_committed
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
      AND a.category = v_category
      AND a.place IS NOT DISTINCT FROM v_place
      AND a.approval <> 'rejected'
      AND a.status <> 'failed';

  IF v_committed + p_amount_cents > v_declared THEN
    RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_PRIZE: % cents requested, % cents of this prize is left',
      p_amount_cents, v_declared - v_committed
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents, entered_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, p_user_id, v_category, v_place,
    p_amount_cents, p_entered_by
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- review_prize_award: body unchanged from 006_payment_functions.sql apart from
-- the claim_deadline_passed check on approve.
CREATE OR REPLACE FUNCTION review_prize_award(
  p_award_id         uuid,
  p_reviewer_id      uuid,
  p_action           text,
  p_rejection_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_tournament    tournaments;
  v_award         prize_awards;
  v_position      record;
  v_available     integer;
  v_new_approval  approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_WITHDRAWN: the organizer withdrew prize award %', p_award_id
      USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_ALREADY_REVIEWED: prize award % already reviewed', p_award_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    IF v_tournament.status = 'cancelled' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
    ) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
    END IF;
    IF now() >= prize_claim_deadline(v_tournament_id) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
    END IF;
    IF v_award.user_id IS NULL THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_missing' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_position FROM prize_pool_position(v_tournament_id);
    IF v_position.distribution <> 'platform' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_position.fully_funded THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: pool_not_funded' USING ERRCODE = 'P0001';
    END IF;

    v_available := available_prize_pool_cents(v_tournament_id, p_award_id);
    IF v_award.amount_cents > v_available THEN
      RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_POOL: % cents requested, % cents of the collected pool is uncommitted',
        v_award.amount_cents, v_available
        USING ERRCODE = 'P0001';
    END IF;

    v_new_approval := 'approved';
    UPDATE prize_awards
      SET approval    = v_new_approval,
          reviewed_by = p_reviewer_id,
          reviewed_at = v_reviewed_at
      WHERE id = p_award_id;
  ELSE
    v_new_approval := 'rejected';
    UPDATE prize_awards
      SET approval         = v_new_approval,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'user_id',         v_award.user_id,
    'amount_cents',    v_award.amount_cents,
    'approval',        v_new_approval,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

-- claim_prize_award_send: body unchanged from 006_payment_functions.sql apart
-- from the claim_deadline_passed refusal.
CREATE OR REPLACE FUNCTION claim_prize_award_send(p_award_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_status        tournament_status;
  v_award         prize_awards;
  v_payee         record;
  v_bank_id       uuid;
BEGIN
  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RETURN 'not_claimable';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.processed_at IS NOT NULL
     OR v_award.approval <> 'approved'
     OR v_award.status <> 'pending' THEN
    RETURN 'not_claimable';
  END IF;

  IF v_status = 'cancelled' THEN
    RETURN 'tournament_cancelled';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
  ) THEN
    RETURN 'cancellation_pending';
  END IF;
  IF now() >= prize_claim_deadline(v_tournament_id) THEN
    RETURN 'claim_deadline_passed';
  END IF;
  IF v_award.user_id IS NULL THEN
    RETURN 'winner_missing';
  END IF;

  IF v_award.amount_cents > available_prize_pool_cents(v_tournament_id, p_award_id) THEN
    RETURN 'pool_insufficient';
  END IF;

  SELECT * INTO v_payee FROM prize_payees(ARRAY[v_award.user_id]);

  SELECT b.id INTO v_bank_id
    FROM player_bank_accounts b
    WHERE b.user_id = v_payee.payee_user_id
      AND b.is_active
      AND b.status = 'verified'
      AND b.chip_bank_account_id IS NOT NULL;
  IF v_bank_id IS NULL THEN
    RETURN 'bank_account_not_verified';
  END IF;

  UPDATE prize_awards
    SET status          = 'processing',
        bank_account_id = v_bank_id,
        payee_user_id   = v_payee.payee_user_id,
        payee_reason    = v_payee.reason
    WHERE id = p_award_id;
  RETURN NULL;
END;
$$;

-- prize_pool_position gains forfeited_cents. A new OUT column changes the
-- return type, which CREATE OR REPLACE can't do, so it is dropped and created.
-- Body otherwise unchanged from 006_payment_functions.sql.
DROP FUNCTION prize_pool_position(uuid);

CREATE FUNCTION prize_pool_position(p_tournament_id uuid)
RETURNS TABLE (
  distribution        text,
  declared_cents      integer,
  funded_cents        integer,
  paid_out_cents      integer,
  balance_cents       integer,
  reserved_cents      integer,
  pending_review_cents integer,
  available_cents     integer,
  fully_funded        boolean,
  forfeited_cents     integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH t AS (
    SELECT COALESCE(tt.prizes->>'distribution', 'organizer') AS distribution,
           declared_prize_total_cents(tt.prizes) AS declared
    FROM tournaments tt
    WHERE tt.id = p_tournament_id
  ),
  ledger AS (
    SELECT COALESCE(SUM(s.total_prize_funding_cents), 0)::integer AS funded,
           COALESCE(SUM(s.total_prizes_cents), 0)::integer        AS paid_out
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id
  ),
  awards AS (
    SELECT
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.approval = 'approved' AND a.status IN ('pending', 'processing')
      ), 0)::integer AS reserved,
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.approval = 'pending'
      ), 0)::integer AS pending_review,
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.forfeited_at IS NOT NULL
      ), 0)::integer AS forfeited
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
  )
  SELECT
    t.distribution,
    t.declared,
    l.funded,
    l.paid_out,
    l.funded - l.paid_out,
    a.reserved,
    a.pending_review,
    GREATEST(0, l.funded - l.paid_out - a.reserved),
    -- Only a platform-distributed pool has to be funded. Nothing declared is
    -- trivially funded.
    t.distribution <> 'platform' OR l.funded >= t.declared,
    a.forfeited
  FROM t, ledger l, awards a;
$$;

REVOKE EXECUTE ON FUNCTION prize_claim_deadline         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION forfeit_expired_prize_awards FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_pool_position          FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prize_claim_deadline         TO service_role;
GRANT EXECUTE ON FUNCTION forfeit_expired_prize_awards TO service_role;
GRANT EXECUTE ON FUNCTION prize_pool_position          TO service_role;
