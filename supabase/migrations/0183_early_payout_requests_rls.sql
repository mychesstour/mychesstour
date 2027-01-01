-- =============================================================================
-- early_payout_requests: RLS and policies (#1116)
-- The organizing organization is the tournament's (an early payout always
-- goes to it: early_payout_problem refuses one when a beneficiary is set).
-- =============================================================================

ALTER TABLE early_payout_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org payout viewers can view payouts"
ON early_payout_requests FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = early_payout_requests.tournament_id
    AND has_org_permission(t.organization_id, 'payout.read')
));

CREATE POLICY "Platform admins can view payouts"
ON early_payout_requests FOR SELECT
USING (has_global_permission('platform.payout.read'));
