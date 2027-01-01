-- =============================================================================
-- tournament_prize_categories: RLS and policies (#1106)
-- Visible with the tournament, like tournament_schedules: the subquery runs
-- under tournaments' own policies.
-- =============================================================================

ALTER TABLE tournament_prize_categories ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Prize categories are visible with their tournament"
ON tournament_prize_categories FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_prize_categories.tournament_id
));
