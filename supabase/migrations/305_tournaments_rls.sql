-- =============================================================================
-- tournaments: RLS and policies (#1102)
-- tournament_details and tournament_entry_fees get their own copies of these
-- with their tables (#1103, #1104).
-- =============================================================================

ALTER TABLE tournaments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public can view published tournaments"
ON tournaments FOR SELECT
USING (status = 'published');

CREATE POLICY "Org members can view own tournaments"
ON tournaments FOR SELECT
USING (has_org_permission(organization_id, 'tournament.read'));

CREATE POLICY "Platform admins can view tournaments"
ON tournaments FOR SELECT
USING (has_global_permission('platform.tournament.read'));
