-- =============================================================================
-- organization_applications: triggers (#1095)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organization_applications
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER guard_review
  BEFORE UPDATE OR DELETE ON organization_applications
  FOR EACH ROW EXECUTE FUNCTION guard_organization_application_review();
