-- =============================================================================
-- player_details: RLS and policies (#1083)
-- "Players can view own profile" comes with guardianships (0060), where
-- can_act_for is created.
-- =============================================================================

ALTER TABLE player_details ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view player profiles"
ON player_details FOR SELECT
USING (has_global_permission('platform.user.read'));
