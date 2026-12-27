-- =============================================================================
-- chargebacks: triggers (#1113)
-- New: an admin closing a dispute as lost makes the loss final, so who did
-- it is kept.
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON chargebacks
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
