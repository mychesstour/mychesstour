-- =============================================================================
-- tournament_cancellation_requests: RLS and policies (#1108)
-- =============================================================================

ALTER TABLE tournament_cancellation_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view own cancellation requests"
ON tournament_cancellation_requests FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_cancellation_requests.tournament_id
    AND has_org_permission(t.organization_id, 'tournament.read')
));

CREATE POLICY "Platform admins can view cancellation requests"
ON tournament_cancellation_requests FOR SELECT
USING (has_global_permission('platform.tournament_cancellation.read'));
