-- =============================================================================
-- player_national_rating_ids: RLS and policies (#1247)
-- =============================================================================

ALTER TABLE player_national_rating_ids ENABLE ROW LEVEL SECURITY;

-- Part of the public profile, so it follows players: hidden when the account is
-- soft-deleted. The subquery runs under the caller's own access.
CREATE POLICY "Viewers of a player can view their national rating ids"
ON player_national_rating_ids FOR SELECT
USING (EXISTS (SELECT 1 FROM players p WHERE p.id = player_national_rating_ids.player_id));
