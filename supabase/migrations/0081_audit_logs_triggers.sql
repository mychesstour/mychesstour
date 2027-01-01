-- =============================================================================
-- audit_logs: triggers (#1093)
-- audit_trail on every audited table created before audit_logs. Later
-- audited tables add theirs in their own files.
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON user_global_roles
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('user_id');

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON players
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON player_details
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('player_id');

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON player_national_rating_ids
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('player_id');

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON oku_verifications
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('player_id');

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON guardianships
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON helper_invitations
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON account_handover
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON profile_claim_requests
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organizations
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
