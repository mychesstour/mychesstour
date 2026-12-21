-- =============================================================================
-- fide_players: RLS and policies (#1078)
-- =============================================================================

ALTER TABLE fide_players ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view FIDE players"
ON fide_players FOR SELECT
USING (true);
