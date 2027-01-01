-- =============================================================================
-- tournament_cancellation_requests: triggers (#1108)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_cancellation_requests
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
