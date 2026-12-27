-- =============================================================================
-- early_payout_requests: triggers (#1116)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON early_payout_requests
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
