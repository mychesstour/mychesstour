-- =============================================================================
-- refunds: RLS and policies (#1114)
-- =============================================================================

ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Players can view refunds of own registrations"
ON refunds FOR SELECT
USING (EXISTS (
  SELECT 1 FROM registrations r
  WHERE r.id = refunds.registration_id
    AND can_act_for(r.player_id)
));

CREATE POLICY "Org refund managers can view tournament refunds"
ON refunds FOR SELECT
USING (EXISTS (
  SELECT 1 FROM registrations r
  JOIN tournaments t ON t.id = r.tournament_id
  WHERE r.id = refunds.registration_id
    AND has_org_permission(t.organization_id, 'refund.read')
));

CREATE POLICY "Platform admins can view refunds"
ON refunds FOR SELECT
USING (has_global_permission('platform.refund.read'));
