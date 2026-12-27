-- =============================================================================
-- sensitive_data_consents: triggers (#1086)
-- =============================================================================

CREATE TRIGGER guard_consent_immutable
  BEFORE UPDATE ON sensitive_data_consents
  FOR EACH ROW EXECUTE FUNCTION guard_consent_immutable();

CREATE TRIGGER check_on_behalf_basis
  BEFORE INSERT OR UPDATE OF withdrawn_at ON sensitive_data_consents
  FOR EACH ROW EXECUTE FUNCTION check_sensitive_data_consent_basis();
