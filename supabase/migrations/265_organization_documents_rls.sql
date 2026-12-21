-- =============================================================================
-- organization_documents: RLS and policies (#1098)
-- "Org managers can view own documents" comes with organization_staff
-- (#1099).
-- =============================================================================

ALTER TABLE organization_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view org documents"
ON organization_documents FOR SELECT
USING (has_global_permission('platform.org_application.read'));
