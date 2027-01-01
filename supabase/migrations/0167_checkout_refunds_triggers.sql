-- =============================================================================
-- checkout_refunds: triggers (#1258)
-- trg_refunds_booked comes with ledger (#1119).
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON checkout_refunds
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();
