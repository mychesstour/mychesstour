-- =============================================================================
-- tournament_entry_fees: RLS and policies (#1104)
-- The same three readers as tournaments, through the fee's tournament.
-- =============================================================================

ALTER TABLE tournament_entry_fees ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can view published tournaments"
ON tournament_entry_fees FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_entry_fees.tournament_id
    AND t.status = 'published'
));

CREATE POLICY "Org members can view own tournaments"
ON tournament_entry_fees FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_entry_fees.tournament_id
    AND has_org_permission(t.organization_id, 'tournament.read')
));

CREATE POLICY "Platform admins can view tournaments"
ON tournament_entry_fees FOR SELECT
USING (has_global_permission('platform.tournament.read'));
