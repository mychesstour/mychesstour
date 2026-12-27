-- =============================================================================
-- payouts: triggers (#1118)
-- trg_payouts_booked comes with ledger (#1119).
-- =============================================================================

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON payouts
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

CREATE CONSTRAINT TRIGGER trg_payouts_early_request
  AFTER INSERT ON payouts
  FOR EACH ROW EXECUTE FUNCTION check_payout_early_request();
