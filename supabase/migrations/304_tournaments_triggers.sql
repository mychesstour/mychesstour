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

CREATE TRIGGER guard_seats_taken
  BEFORE UPDATE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION guard_tournament_seats_taken();
