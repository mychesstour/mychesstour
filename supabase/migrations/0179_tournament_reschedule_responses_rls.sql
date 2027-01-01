-- =============================================================================
-- tournament_reschedule_responses: RLS and policies (#1115)
-- =============================================================================

ALTER TABLE tournament_reschedule_responses ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Players can view reschedule choices of own registrations"
ON tournament_reschedule_responses FOR SELECT
USING (EXISTS (
  SELECT 1 FROM registrations r
  WHERE r.id = tournament_reschedule_responses.registration_id
    AND can_act_for(r.player_id)
));

CREATE POLICY "Platform admins can view reschedule choices"
ON tournament_reschedule_responses FOR SELECT
USING (has_global_permission('platform.tournament_reschedule.read'));

CREATE POLICY "Org members can view reschedule choices"
ON tournament_reschedule_responses FOR SELECT
USING (EXISTS (
  SELECT 1 FROM registrations r
  JOIN tournaments t ON t.id = r.tournament_id
  WHERE r.id = tournament_reschedule_responses.registration_id
    AND has_org_permission(t.organization_id, 'registration.read')
));
