-- =============================================================================
-- Tournaments whose dates pass while still awaiting prize funding (#612)
--
-- A platform-distributed tournament publishes into 'pending_funding' and stays
-- unlisted until its sponsors pay. Until now nothing looked at its dates while
-- it waited. The daily payout run (POST /api/v1/cron/payouts, the prize funding
-- pass in src/services/prizes/funding-requests.ts) now does, with "today at
-- the venue" resolved in the app by getTodayInTimeZone, as for every other
-- date-derived stage (wiki/tournament-editing.md):
--
--   * a set number of days before the registration deadline it reminds the
--     organizer, once. claim_funding_reminder stamps funding_reminder_sent_at
--     so a retried or overlapping run never sends it twice. Moving the
--     deadline doesn't re-arm it.
--   * once the venue's today reaches the start date it cancels the tournament
--     (cancel_unfunded_tournament). The app then withdraws the open payment
--     links (reconcile_prize_funding_requests cancels every open request of a
--     cancelled tournament), queues the return of anything already paid in
--     (#610) and emails the organizer and the platform admins.
--
-- release_funded_tournament also refuses, on its own, to list a tournament
-- whose first day has begun at the venue: a sponsor paying late through a link
-- that was still open would otherwise list a tournament that has already
-- started (the webhook releases through settle_prize_funding, with no app in
-- between to ask). tournament_start_instant is the start-side twin of
-- tournament_end_instant: an instant, so the comparison needs no "today", and
-- the same instant at which getTodayInTimeZone(timezone) reaches start_date.
-- cancel_unfunded_tournament checks it too, so the database never cancels a
-- tournament the app was wrong about.
--
-- A tournament awaiting funding has no registrations (checkout requires
-- 'published'), so cancelling it refunds no one. A cancellation request the
-- organizer filed and an admin hasn't reviewed yet is closed as approved, with
-- no reviewer: the tournament is cancelled either way, and an open request
-- would hold back the prize pool's return (prize_pool_returnable).
-- =============================================================================

ALTER TABLE tournaments ADD COLUMN funding_reminder_sent_at timestamptz;

COMMENT ON COLUMN tournaments.funding_reminder_sent_at IS
  'When the organizer was reminded that this tournament is still awaiting prize funding close to its registration deadline (#612). Set once by claim_funding_reminder.';

CREATE OR REPLACE FUNCTION tournament_start_instant(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (t.start_date::timestamp AT TIME ZONE t.timezone)
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;

CREATE OR REPLACE FUNCTION release_funded_tournament(p_tournament_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status tournament_status;
BEGIN
  SELECT status INTO v_status FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR v_status <> 'pending_funding' THEN
    RETURN false;
  END IF;
  IF now() >= tournament_start_instant(p_tournament_id) THEN
    RETURN false;
  END IF;
  IF NOT COALESCE((SELECT p.fully_funded FROM prize_pool_position(p_tournament_id) p), false) THEN
    RETURN false;
  END IF;

  UPDATE tournaments SET status = 'published' WHERE id = p_tournament_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION claim_funding_reminder(p_tournament_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE tournaments
    SET funding_reminder_sent_at = now()
    WHERE id = p_tournament_id
      AND status = 'pending_funding'
      AND funding_reminder_sent_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION cancel_unfunded_tournament(p_tournament_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status tournament_status;
BEGIN
  SELECT status INTO v_status FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'pending_funding' OR now() < tournament_start_instant(p_tournament_id) THEN
    RETURN false;
  END IF;

  UPDATE tournaments SET status = 'cancelled' WHERE id = p_tournament_id;

  UPDATE tournament_cancellation_requests
    SET status      = 'approved',
        reviewed_by = NULL,
        reviewed_at = now()
    WHERE tournament_id = p_tournament_id
      AND status = 'pending';

  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_funding_reminder(uuid)     FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cancel_unfunded_tournament(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_funding_reminder(uuid)     TO service_role;
GRANT EXECUTE ON FUNCTION cancel_unfunded_tournament(uuid) TO service_role;
