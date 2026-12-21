-- =============================================================================
-- commission_rates: triggers (#1101)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON commission_rates
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
