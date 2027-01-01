-- =============================================================================
-- organization_pricing_plans: RLS and policies (#1096)
-- "Org staff can view their pricing plans" comes with organization_staff
-- (#1099).
-- =============================================================================

ALTER TABLE organization_pricing_plans ENABLE ROW LEVEL SECURITY;

-- The reason is a note between platform admins, and the organization's own
-- staff can read its rows. The admin page reads it as the service role.
REVOKE SELECT ON organization_pricing_plans FROM anon, authenticated;
GRANT SELECT (id, organization_id, plan, created_at)
  ON organization_pricing_plans TO anon, authenticated;

CREATE POLICY "Platform admins can view pricing plans"
ON organization_pricing_plans FOR SELECT
USING (has_global_permission('platform.org_pricing_plan.read'));
