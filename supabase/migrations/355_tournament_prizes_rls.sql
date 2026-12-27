-- =============================================================================
-- tournament_prizes: RLS and policies (#1107)
-- A prize, and its winner, is visible to whoever can see its tournament (the
-- subquery runs under tournaments' own policies), so winners need no read
-- key.
-- =============================================================================

ALTER TABLE tournament_prizes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Prizes are visible with their tournament"
ON tournament_prizes FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_prizes.tournament_id
));
