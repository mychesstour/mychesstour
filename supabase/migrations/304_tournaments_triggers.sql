-- =============================================================================
-- tournaments: triggers (#1102)
-- guard_paid_fields sorts before guard_seats_taken, so a capacity decrease
-- after payment reports the paid lock.
-- =============================================================================

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER guard_paid_fields
  BEFORE UPDATE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION guard_tournament_paid_fields();

CREATE TRIGGER guard_deadline_later
  BEFORE UPDATE OF registration_deadline ON tournaments
  FOR EACH ROW
  WHEN (OLD.status = 'published' AND NEW.registration_deadline < OLD.registration_deadline)
  EXECUTE FUNCTION guard_tournament_deadline_later();

CREATE TRIGGER guard_seats_taken
  BEFORE UPDATE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION guard_tournament_seats_taken();
