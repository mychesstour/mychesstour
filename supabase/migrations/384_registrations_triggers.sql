-- =============================================================================
-- registrations: triggers (#1110)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON registrations
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER enforce_tournament_capacity
  BEFORE INSERT ON registrations
  FOR EACH ROW EXECUTE FUNCTION check_tournament_capacity();

CREATE TRIGGER guard_withdrawn_registration
  BEFORE UPDATE ON registrations
  FOR EACH ROW EXECUTE FUNCTION guard_withdrawn_registration();
