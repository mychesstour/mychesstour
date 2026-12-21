-- =============================================================================
-- organization_applications: RLS and policies (#1095)
-- =============================================================================

ALTER TABLE organization_applications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view organization applications"
ON organization_applications FOR SELECT
USING (has_global_permission('platform.org_application.read'));
