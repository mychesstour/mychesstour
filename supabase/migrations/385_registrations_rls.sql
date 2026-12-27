-- =============================================================================
-- registrations: RLS and policies (#1110)
-- =============================================================================

ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Players can view own registrations"
ON registrations FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Org members can view tournament registrations"
ON registrations FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = registrations.tournament_id
    AND has_org_permission(t.organization_id, 'registration.read')
));

CREATE POLICY "Platform admins can view registrations"
ON registrations FOR SELECT
USING (has_global_permission('platform.tournament.read'));
