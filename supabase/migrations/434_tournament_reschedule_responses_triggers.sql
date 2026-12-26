-- =============================================================================
-- tournament_reschedule_responses: triggers (#1115)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_reschedule_responses
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('registration_id');
