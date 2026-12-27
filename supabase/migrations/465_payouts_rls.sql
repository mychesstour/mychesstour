-- =============================================================================
-- payouts: RLS and policies (#1118)
-- The organizing organization is the tournament's; the recipient's viewers
-- (an accepted beneficiary) see it through recipient_org_id.
-- =============================================================================

ALTER TABLE payouts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org payout viewers can view payouts"
ON payouts FOR SELECT
USING (
  has_org_permission(recipient_org_id, 'payout.read')
  OR EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = payouts.tournament_id
      AND has_org_permission(t.organization_id, 'payout.read')
  )
);

CREATE POLICY "Platform admins can view payouts"
ON payouts FOR SELECT
USING (has_global_permission('platform.payout.read'));
