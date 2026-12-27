-- =============================================================================
-- tournament_schedules: triggers (#1105)
-- trg_tournament_entry_fees_periods watches the fees and the tournaments
-- columns it compares with, so it is created on each under the same name.
-- =============================================================================

CREATE TRIGGER shift_tournament_schedule
  AFTER UPDATE OF start_date, end_date ON tournaments
  FOR EACH ROW
  WHEN (OLD.start_date IS DISTINCT FROM NEW.start_date
        OR OLD.end_date IS DISTINCT FROM NEW.end_date)
  EXECUTE FUNCTION shift_tournament_schedule();

CREATE CONSTRAINT TRIGGER trg_tournament_schedules_dates
  AFTER INSERT OR UPDATE ON tournament_schedules
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_schedule_dates();

CREATE CONSTRAINT TRIGGER trg_tournament_schedules_dates
  AFTER UPDATE OF start_date, end_date, status ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_schedule_dates();

CREATE CONSTRAINT TRIGGER trg_tournament_entry_fees_periods
  AFTER INSERT OR UPDATE ON tournament_entry_fees
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_entry_fee_periods();

CREATE CONSTRAINT TRIGGER trg_tournament_entry_fees_periods
  AFTER UPDATE OF registration_deadline ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_entry_fee_periods();

CREATE TRIGGER shift_tournament_late_fees
  AFTER UPDATE OF registration_deadline ON tournaments
  FOR EACH ROW
  WHEN (OLD.registration_deadline IS DISTINCT FROM NEW.registration_deadline)
  EXECUTE FUNCTION shift_tournament_late_fees();

CREATE CONSTRAINT TRIGGER trg_tournaments_deadline_before_schedule
  AFTER INSERT OR UPDATE ON tournament_schedules
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_deadline_before_schedule();

CREATE CONSTRAINT TRIGGER trg_tournaments_deadline_before_schedule
  AFTER UPDATE OF registration_deadline, start_date, timezone, status ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_deadline_before_schedule();
