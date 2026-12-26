-- =============================================================================
-- checkout_attempts: triggers (#1111)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON checkout_attempts
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
