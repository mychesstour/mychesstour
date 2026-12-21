-- =============================================================================
-- tournament_details: RLS and policies (#1103)
-- The nominated beneficiary's read comes with the payout functions.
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
