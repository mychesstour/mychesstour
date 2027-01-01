-- =============================================================================
-- tournament_prizes: RLS and policies (#1107)
-- A prize is visible to whoever can see its tournament (the subquery runs
-- under tournaments' own policies). Who won it isn't readable here, where the
-- row would name the winner of an OKU prize whatever their consent says
-- (#1180): clients read public_tournament_winners, and the organizer's pages
-- read as the service role.
-- =============================================================================

ALTER TABLE tournament_prizes ENABLE ROW LEVEL SECURITY;

REVOKE SELECT ON tournament_prizes FROM anon, authenticated;
GRANT SELECT (id, tournament_id, category_id, placement, cash_cents, items, description)
  ON tournament_prizes TO anon, authenticated;

CREATE POLICY "Prizes are visible with their tournament"
ON tournament_prizes FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_prizes.tournament_id
));
