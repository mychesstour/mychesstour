-- =============================================================================
-- tournament_details: triggers (#1103)
-- trg_tournament_details_commission_fixed watches both tables (a change of
-- tournaments.status or of the terms), so it is created on each under the
-- same name.
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_details
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('tournament_id');

CREATE TRIGGER create_details
  AFTER INSERT ON tournaments
  FOR EACH ROW EXECUTE FUNCTION create_tournament_details();

CREATE TRIGGER fix_commission_rate
  AFTER INSERT OR UPDATE OF status ON tournaments
  FOR EACH ROW EXECUTE FUNCTION fix_tournament_commission_rate();

CREATE TRIGGER fix_commission_rate
  BEFORE UPDATE OF commission_rate, commission_min_cents ON tournament_details
  FOR EACH ROW EXECUTE FUNCTION fix_tournament_commission_rate();

CREATE TRIGGER guard_beneficiary_columns
  BEFORE INSERT OR UPDATE ON tournament_details
  FOR EACH ROW EXECUTE FUNCTION guard_tournament_beneficiary_columns();

CREATE CONSTRAINT TRIGGER trg_tournaments_has_details
  AFTER INSERT ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_has_details();

CREATE CONSTRAINT TRIGGER trg_tournament_details_commission_fixed
  AFTER INSERT OR UPDATE OF commission_rate, commission_min_cents ON tournament_details
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_details_state('commission');

CREATE CONSTRAINT TRIGGER trg_tournament_details_commission_fixed
  AFTER INSERT OR UPDATE OF status ON tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_details_state('commission');

CREATE CONSTRAINT TRIGGER trg_tournament_details_published_by
  AFTER INSERT OR UPDATE OF published_by ON tournament_details
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_tournament_details_state('published_by');
