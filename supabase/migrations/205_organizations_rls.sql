-- =============================================================================
-- organizations: RLS and policies (#1092)
-- "Staff can view own org" comes with organization_staff (#1099).
-- =============================================================================

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can view approved organizations"
ON organizations FOR SELECT
USING (approved_at IS NOT NULL);

CREATE POLICY "Platform admins can view organizations"
ON organizations FOR SELECT
USING (has_global_permission('platform.organization.read'));
