-- =============================================================================
-- pending_gateway_fees: RLS and policies (#1283)
-- =============================================================================

ALTER TABLE pending_gateway_fees ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view the fees not known yet"
ON pending_gateway_fees FOR SELECT
USING (has_global_permission('platform.payment.read'));
