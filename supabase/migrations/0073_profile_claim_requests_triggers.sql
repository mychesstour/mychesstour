-- =============================================================================
-- profile_claim_requests: triggers (#1263)
-- =============================================================================

CREATE TRIGGER clear_profile_claim_requested_at
  AFTER UPDATE OF status ON profile_claim_requests
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status <> 'pending')
  EXECUTE FUNCTION clear_profile_claim_requested_at();
