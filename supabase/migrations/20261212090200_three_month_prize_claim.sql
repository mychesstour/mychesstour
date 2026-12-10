-- =============================================================================
-- A three-month prize claim window, dated from the tournament's end date.
--
-- 20261211090000_prize_claim_deadline.sql gave a winner twelve calendar months
-- after the tournament to claim a prize the platform distributes. It is now
-- three: a winner can claim through the same calendar date three months after
-- the last day of play (end_date), in the venue's timezone, and the deadline
-- is the midnight after it. A tournament ending on 10 March can be claimed
-- for until the end of 10 June; one ending on 30 November until the end of
-- the last day of February. The date is counted from end_date itself, not
-- from the instant after it, so month ends don't shift it by a day.
--
-- Everything keyed on prize_claim_deadline follows: entering a winner and
-- approving an award are refused from it, a claim returns
-- claim_deadline_passed, the daily run forfeits approved awards still
-- unclaimed, and prize_pool_returnable releases every declared prize not being
-- sent, so a prize with no winner goes back to the funders at the same point.
--
--   prize_claim_deadline(tournament)  redefined as above.
--   forfeit_expired_prize_awards  as in 20261211090000 apart from the
--     failure_reason text.
-- =============================================================================

CREATE OR REPLACE FUNCTION prize_claim_deadline(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT ((t.end_date + interval '3 months')::date + 1)::timestamp AT TIME ZONE t.timezone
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
          failure_reason = 'forfeited: unclaimed three months after the tournament ended'
      WHERE a.id = v_award.id;

    award_id      := v_award.id;
    tournament_id := v_award.tournament_id;
    amount_cents  := v_award.amount_cents;
    RETURN NEXT;
  END LOOP;
END;
$$;

COMMENT ON COLUMN prize_awards.forfeited_at IS
  'Set by forfeit_expired_prize_awards when an approved award was still unclaimed three months after the tournament ended (#668, #610). The award is failed and its money is residual for the funders.';

REVOKE EXECUTE ON FUNCTION prize_claim_deadline         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION forfeit_expired_prize_awards FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prize_claim_deadline         TO service_role;
GRANT EXECUTE ON FUNCTION forfeit_expired_prize_awards TO service_role;
