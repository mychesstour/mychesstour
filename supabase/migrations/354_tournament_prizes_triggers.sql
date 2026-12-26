-- =============================================================================
-- tournament_prizes: triggers (#1107)
-- A prize's earlier winners stay in audit_logs through this trigger.
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_prizes
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER clear_winner_entered_by
  BEFORE UPDATE OF winner ON tournament_prizes
  FOR EACH ROW
  WHEN (NEW.winner IS NULL AND NEW.winner_entered_by IS NOT NULL)
  EXECUTE FUNCTION clear_prize_winner_entered_by();
