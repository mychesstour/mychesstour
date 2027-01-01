-- =============================================================================
-- send_budget_requests: RLS and policies (#1117)
-- The payout queue shows payouts awaiting budget.
-- =============================================================================

ALTER TABLE send_budget_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view send budget requests"
ON send_budget_requests FOR SELECT
USING (has_global_permission('platform.payout.read'));
