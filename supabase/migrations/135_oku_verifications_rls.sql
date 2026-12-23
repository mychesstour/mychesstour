-- =============================================================================
-- oku_verifications: RLS and policies (#1085)
-- The player's own policy and the oku-documents storage policies call
-- can_act_for, so they come with guardianships.
-- =============================================================================

ALTER TABLE oku_verifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view OKU verifications"
ON oku_verifications FOR SELECT
USING (has_global_permission('platform.oku.read'));
