-- =============================================================================
-- organization_staff: RLS and policies (#1099)
-- Also the policies on earlier tables that need is_org_member or
-- has_org_permission.
-- =============================================================================

ALTER TABLE organization_staff ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can view own org"
ON organizations FOR SELECT
USING (deleted_at IS NULL AND is_org_member(id));

CREATE POLICY "Org admins can view org-scoped audit logs"
ON audit_logs FOR SELECT
USING (
  organization_id IS NOT NULL
  AND has_org_permission(organization_id, 'org.audit_log.read')
);

CREATE POLICY "Org staff can view their pricing plans"
ON organization_pricing_plans FOR SELECT
USING (has_org_permission(organization_id, 'pricing_plan.read'));

CREATE POLICY "Org bank managers can view own bank accounts"
ON organization_bank_accounts FOR SELECT
USING (has_org_permission(organization_id, 'bank_account.read'));

CREATE POLICY "Org managers can view own documents"
ON organization_documents FOR SELECT
USING (has_org_permission(organization_id, 'org.document.read'));

CREATE POLICY "Staff can view org staff"
ON organization_staff FOR SELECT
USING (is_org_member(organization_id));

CREATE POLICY "Platform admins can view memberships"
ON organization_staff FOR SELECT
USING (has_global_permission('platform.organization.read'));

CREATE POLICY "Staff can view own agreement acceptances"
ON organizer_agreement_acceptances FOR SELECT
USING (is_org_member(organization_id));

-- The settings page shows what was verified, to whoever may edit it.
CREATE POLICY "Org managers can view own applications"
ON organization_applications FOR SELECT
USING (has_org_permission(organization_id, 'org.update'));
