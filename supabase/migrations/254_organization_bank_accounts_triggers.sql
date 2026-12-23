-- =============================================================================
-- organization_bank_accounts: triggers (#1097)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organization_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
