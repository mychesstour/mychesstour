-- =============================================================================
-- players: RLS and policies (#1082)
-- players holds only what a public profile shows; public pages read it with
-- the session client. A soft-deleted account hides its player from everyone
-- but platform admins.
-- =============================================================================

ALTER TABLE players ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can view players"
ON players FOR SELECT
USING (NOT player_account_is_deleted(id));

CREATE POLICY "Platform admins can view players"
ON players FOR SELECT
USING (has_global_permission('platform.user.read'));
