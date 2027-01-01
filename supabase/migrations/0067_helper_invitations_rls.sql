-- =============================================================================
-- helper_invitations: RLS and policies (#1089)
-- =============================================================================

ALTER TABLE helper_invitations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Players can view their own helper invitations"
ON helper_invitations FOR SELECT
USING (player_user_id = (SELECT auth.uid()));
