-- =============================================================================
-- organization_staff: triggers (#1099)
-- trg_organization_staff_single_owner is the old enforce_single_owner under
-- the doc's name.
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organization_staff
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('user_id');

CREATE CONSTRAINT TRIGGER trg_organization_staff_single_owner
  AFTER INSERT OR UPDATE OF role_id, organization_id OR DELETE ON organization_staff
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_organization_single_owner();
