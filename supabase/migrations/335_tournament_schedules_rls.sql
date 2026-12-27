-- =============================================================================
-- tournament_schedules: RLS and policies (#1105)
-- Visible with the tournament: the subquery runs under tournaments' own
-- policies (anyone once published; tournament.read and
-- platform.tournament.read before).
-- =============================================================================

ALTER TABLE tournament_schedules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Schedule items are visible with their tournament"
ON tournament_schedules FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_schedules.tournament_id
));
