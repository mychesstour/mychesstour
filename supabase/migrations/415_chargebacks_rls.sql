-- =============================================================================
-- chargebacks: RLS and policies (#1113)
-- =============================================================================

ALTER TABLE chargebacks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view tournament chargebacks"
ON chargebacks FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = chargebacks.tournament_id
    AND has_org_permission(t.organization_id, 'chargeback.read')
));

CREATE POLICY "Platform admins can view chargebacks"
ON chargebacks FOR SELECT
USING (has_global_permission('platform.chargeback.read'));
