-- =============================================================================
-- ledger: RLS and policies (#1119)
-- Organizers see their tournaments' money, except CHIP's fees (the
-- platform's cost).
-- =============================================================================

ALTER TABLE ledger ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view their tournaments' ledger entries"
ON ledger FOR SELECT
USING (
  type <> 'gateway_fee'
  AND has_org_permission(organization_id, 'payment.read')
);

CREATE POLICY "Platform admins can view the ledger"
ON ledger FOR SELECT
USING (has_global_permission('platform.payment.read'));
