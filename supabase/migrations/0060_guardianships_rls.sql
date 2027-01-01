-- =============================================================================
-- guardianships: RLS and policies (#1087)
-- Also the policies on earlier tables that call can_act_for (0058).
-- =============================================================================

ALTER TABLE guardianships ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Players can view own profile"
ON player_details FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Players and those acting for them can view their Terms acceptances"
ON terms_acceptances FOR SELECT
USING (accepted_by = (SELECT auth.uid()) OR can_act_for(on_behalf));

CREATE POLICY "Players and those acting for them can view their OKU verification"
ON oku_verifications FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Users can view own sensitive data consents"
ON sensitive_data_consents FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Guardian and dependent can view their guardianship"
ON guardianships FOR SELECT
USING (
  guardian_user_id = (SELECT auth.uid())
  OR dependent_player_id = app_player_id()
);
