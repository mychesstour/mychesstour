-- =============================================================================
-- organization_applications: RLS and policies (#1095)
-- Also an applicant's read of the organization they applied for.
-- =============================================================================

ALTER TABLE organization_applications ENABLE ROW LEVEL SECURITY;

-- Whoever submitted it, review and note included. They aren't staff until the
-- application is approved, so no organization policy covers them.
CREATE POLICY "Applicants can view own applications"
ON organization_applications FOR SELECT
USING (submitted_by = (SELECT auth.uid()));

-- The organization under review, or rejected, which the public can't see.
-- created_by is who applied. Once soft-deleted, only platform admins see it.
CREATE POLICY "Applicants can view own organization"
ON organizations FOR SELECT
USING (deleted_at IS NULL AND created_by = (SELECT auth.uid()));

CREATE POLICY "Platform admins can view organization applications"
ON organization_applications FOR SELECT
USING (has_global_permission('platform.org_application.read'));
