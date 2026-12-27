-- =============================================================================
-- winner_entry_reminders: functions (#1120)
-- =============================================================================

-- Records and returns the winner-entry reminders due now, once each (the
-- payout cron sends them). For each tournament still awaiting winners
-- (tournaments_awaiting_winners), by venue date: 'first' once the last day
-- of play is over; 'second' once the venue day the first was sent on is
-- over. The second interval is fixed at one day (was p_second_after_days,
-- 7), so the parameter is gone. ON CONFLICT makes concurrent runs safe:
-- only the run that records a row returns it. winners_missing goes in the
-- email.
CREATE FUNCTION claim_winner_entry_reminders()
RETURNS TABLE (
  stage           winner_entry_reminder_stage,
  tournament_id   uuid,
  organization_id uuid,
  name            text,
  end_date        date,
  winners_missing integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH awaiting AS (
    SELECT a.*, t.timezone
    FROM tournaments_awaiting_winners(NULL) a
    JOIN tournaments t ON t.id = a.tournament_id
    WHERE a.venue_today > a.end_date
  ),
  due AS (
    SELECT a.*,
           CASE
             WHEN NOT EXISTS (
               SELECT 1 FROM winner_entry_reminders r
               WHERE r.tournament_id = a.tournament_id AND r.stage = 'first'
             ) THEN 'first'
             WHEN EXISTS (
               SELECT 1 FROM winner_entry_reminders r
               WHERE r.tournament_id = a.tournament_id AND r.stage = 'first'
                 AND (r.sent_at AT TIME ZONE a.timezone)::date < a.venue_today
             ) THEN 'second'
           END::winner_entry_reminder_stage AS due_stage
    FROM awaiting a
  ),
  recorded AS (
    INSERT INTO winner_entry_reminders (tournament_id, stage)
    SELECT d.tournament_id, d.due_stage FROM due d WHERE d.due_stage IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING winner_entry_reminders.tournament_id, winner_entry_reminders.stage
  )
  SELECT r.stage, d.tournament_id, d.organization_id, d.name, d.end_date, d.winners_missing
  FROM recorded r
  JOIN due d ON d.tournament_id = r.tournament_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_winner_entry_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_winner_entry_reminders() TO service_role;
