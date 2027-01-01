-- =============================================================================
-- payments: RLS and policies (#1112)
-- A line's payer is its checkout attempt's; the participant (or whoever
-- acts for them) sees the lines for their registration.
-- =============================================================================

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Players can view own payments"
ON payments FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM checkout_attempts a
    WHERE a.id = payments.checkout_attempt_id
      AND a.payer_user_id = (SELECT auth.uid())
  )
  OR EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.id = payments.registration_id
      AND can_act_for(r.player_id)
  )
);

CREATE POLICY "Org members can view tournament payments"
ON payments FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = payments.tournament_id
    AND has_org_permission(t.organization_id, 'payment.read')
));

CREATE POLICY "Platform admins can view payments"
ON payments FOR SELECT
USING (has_global_permission('platform.payment.read'));
