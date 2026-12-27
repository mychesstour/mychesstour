-- =============================================================================
-- terms_acceptances: triggers (#1084)
-- =============================================================================

CREATE TRIGGER check_on_behalf_basis
  BEFORE INSERT ON terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION check_terms_acceptance_basis();

CREATE TRIGGER guard_append_only
  BEFORE UPDATE OR DELETE ON terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION guard_append_only();
