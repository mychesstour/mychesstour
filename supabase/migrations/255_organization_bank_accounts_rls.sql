-- =============================================================================
-- organization_bank_accounts: RLS and policies (#1097)
-- "Org bank managers can view own bank accounts" comes with
-- organization_staff (#1099).
-- =============================================================================

ALTER TABLE organization_bank_accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view bank accounts"
ON organization_bank_accounts FOR SELECT
USING (has_global_permission('platform.bank_account.read'));
