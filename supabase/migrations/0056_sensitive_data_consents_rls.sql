-- =============================================================================
-- sensitive_data_consents: RLS and policies (#1086)
-- "Users can view own sensitive data consents" calls can_act_for, so it comes
-- with guardianships (0060).
-- =============================================================================

ALTER TABLE sensitive_data_consents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view sensitive data consents"
ON sensitive_data_consents FOR SELECT
USING (has_global_permission('platform.oku.read'));
