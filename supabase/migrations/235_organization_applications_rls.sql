-- =============================================================================
-- organization_applications: RLS and policies (#1095)
-- =============================================================================

ALTER TABLE organization_applications ENABLE ROW LEVEL SECURITY;

-- Whoever submitted it, review and note included. They aren't staff until the
-- application is approved, so no organization policy covers them.
CREATE POLICY "Applicants can view own applications"
ON organization_applications FOR SELECT
USING (submitted_by = (SELECT auth.uid()));

CREATE POLICY "Platform admins can view organization applications"
ON organization_applications FOR SELECT
USING (has_global_permission('platform.org_application.read'));
