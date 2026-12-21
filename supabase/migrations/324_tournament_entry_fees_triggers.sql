-- =============================================================================
-- tournament_entry_fees: triggers (#1104)
-- Each constraint trigger watches both tables (the fees, and the tournaments
-- column it compares with), so it is created on each under the same name.
-- trg_tournament_entry_fees_periods comes with tournament_schedules (#1105).
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_entry_fees
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE CONSTRAINT TRIGGER trg_tournament_entry_fees_standard
  AFTER INSERT OR UPDATE OR DELETE ON tournament_entry_fees
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_entry_fees('standard');

CREATE CONSTRAINT TRIGGER trg_tournament_entry_fees_standard
  AFTER INSERT OR UPDATE OF status ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_entry_fees('standard');

CREATE CONSTRAINT TRIGGER trg_tournament_entry_fees_age_cutoff
  AFTER INSERT OR UPDATE ON tournament_entry_fees
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_entry_fees('age_cutoff');

CREATE CONSTRAINT TRIGGER trg_tournament_entry_fees_age_cutoff
  AFTER UPDATE OF age_cutoff_date ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_entry_fees('age_cutoff');
