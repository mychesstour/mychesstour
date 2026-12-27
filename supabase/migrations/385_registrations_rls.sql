-- =============================================================================
-- registrations: RLS and policies (#1110)
-- Also the policies on tournaments and tournament_entry_fees that need
-- participates_in_tournament.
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

CREATE POLICY "Participants can view their cancelled tournaments"
ON tournaments FOR SELECT
TO authenticated
USING (status = 'cancelled' AND participates_in_tournament(id));

CREATE POLICY "Participants can view their cancelled tournaments"
ON tournament_entry_fees FOR SELECT
TO authenticated
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_entry_fees.tournament_id
    AND t.status = 'cancelled'
    AND participates_in_tournament(t.id)
));
