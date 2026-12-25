-- =============================================================================
-- tournament_details: RLS and policies (#1103)
-- The nominated beneficiary reads the row from the nomination on, accepted or
-- not: it answers the nomination knowing the commission terms.
-- =============================================================================

ALTER TABLE tournament_details ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view own tournaments"
ON tournament_details FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_details.tournament_id
    AND has_org_permission(t.organization_id, 'tournament.read')
));

CREATE POLICY "Platform admins can view tournaments"
ON tournament_details FOR SELECT
USING (has_global_permission('platform.tournament.read'));

CREATE POLICY "Nominated beneficiaries can view tournament details"
ON tournament_details FOR SELECT
USING (has_org_permission(beneficiary_organization_id, 'payout.beneficiary.respond'));
