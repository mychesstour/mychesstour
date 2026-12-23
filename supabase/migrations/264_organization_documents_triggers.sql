-- =============================================================================
-- organization_documents: triggers (#1098)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organization_documents
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
