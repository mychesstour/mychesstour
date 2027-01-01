-- =============================================================================
-- profile_claim_requests: RLS and policies (#1091)
-- A player has no policy: a row exists only when the details they gave match
-- an old record, so reading it would show whether a person has one here. They
-- see users.profile_claim_requested_at instead (#1263).
-- =============================================================================

ALTER TABLE profile_claim_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view profile claim requests"
ON profile_claim_requests FOR SELECT
USING (has_global_permission('platform.profile_claim.read'));
