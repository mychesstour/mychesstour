-- =============================================================================
-- account_deletion_emails: RLS (#1052)
-- Only the server reads it, through claim_account_deletion_emails: RLS with no
-- policies, so clients see nothing.
-- =============================================================================

ALTER TABLE account_deletion_emails ENABLE ROW LEVEL SECURITY;
