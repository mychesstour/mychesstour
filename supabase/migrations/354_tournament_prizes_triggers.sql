-- =============================================================================
-- tournament_prizes: triggers (#1107)
-- A prize's earlier winners stay in audit_logs through this trigger.
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON tournament_prizes
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
