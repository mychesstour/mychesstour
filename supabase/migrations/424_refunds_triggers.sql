-- =============================================================================
-- refunds: triggers (#1114)
-- trg_refunds_booked comes with ledger (#1119).
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE CONSTRAINT TRIGGER trg_refunds_line
  AFTER INSERT OR UPDATE OF payment_id ON refunds
  FOR EACH ROW EXECUTE FUNCTION check_refund_line();
