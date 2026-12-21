-- =============================================================================
-- players: RLS and policies (#1082)
-- players holds only what a public profile shows; public pages read it with
-- the session client.
-- =============================================================================

ALTER TABLE players ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view players"
ON players FOR SELECT
USING (true);
