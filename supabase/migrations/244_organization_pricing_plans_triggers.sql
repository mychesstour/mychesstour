-- =============================================================================
-- organization_pricing_plans: triggers (#1096)
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON organization_pricing_plans
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE TRIGGER guard_append_only
  BEFORE UPDATE OR DELETE ON organization_pricing_plans
  FOR EACH ROW EXECUTE FUNCTION guard_append_only();
