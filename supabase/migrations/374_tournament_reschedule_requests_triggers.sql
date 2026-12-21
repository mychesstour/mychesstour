-- =============================================================================
-- tournament_reschedule_requests: triggers (#1109)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
