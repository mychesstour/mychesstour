-- =============================================================================
-- checkout_attempts: RLS and policies (#1111)
-- The payer, and whoever acts for the payer's own player (a guardian or
-- helper of the payer).
-- =============================================================================

ALTER TABLE checkout_attempts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Payers can view own checkout attempts"
ON checkout_attempts FOR SELECT
USING (
  payer_user_id = (SELECT auth.uid())
  OR can_act_for((SELECT p.id FROM players p
                  WHERE p.user_id = checkout_attempts.payer_user_id))
);

CREATE POLICY "Org members can view tournament checkout attempts"
ON checkout_attempts FOR SELECT
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = checkout_attempts.tournament_id
    AND has_org_permission(t.organization_id, 'payment.read')
));

CREATE POLICY "Platform admins can view checkout attempts"
ON checkout_attempts FOR SELECT
USING (has_global_permission('platform.payment.read'));
