-- =============================================================================
-- organization_pricing_plans: RLS and policies (#1096)
-- "Org staff can view their pricing plans" comes with organization_staff
-- (#1099).
-- =============================================================================

ALTER TABLE organization_pricing_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view pricing plans"
ON organization_pricing_plans FOR SELECT
USING (has_global_permission('platform.org_pricing_plan.read'));
