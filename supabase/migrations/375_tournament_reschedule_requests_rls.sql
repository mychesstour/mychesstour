-- =============================================================================
-- tournament_reschedule_requests: RLS and policies (#1109)
-- =============================================================================

ALTER TABLE tournament_reschedule_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view own reschedule requests"
ON tournament_reschedule_requests FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_reschedule_requests.tournament_id
    AND has_org_permission(t.organization_id, 'tournament.read')
));

CREATE POLICY "Platform admins can view reschedule requests"
ON tournament_reschedule_requests FOR SELECT
USING (has_global_permission('platform.tournament_reschedule.read'));
