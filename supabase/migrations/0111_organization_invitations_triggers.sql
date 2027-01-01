-- =============================================================================
-- organization_invitations: triggers (#1100)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organization_invitations
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
