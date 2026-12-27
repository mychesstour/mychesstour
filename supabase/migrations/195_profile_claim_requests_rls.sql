-- =============================================================================
-- profile_claim_requests: RLS and policies (#1091)
-- =============================================================================

ALTER TABLE profile_claim_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own profile claim requests"
ON profile_claim_requests FOR SELECT
USING (user_id = (SELECT auth.uid()));

CREATE POLICY "Platform admins can view profile claim requests"
ON profile_claim_requests FOR SELECT
USING (has_global_permission('platform.profile_claim.read'));
