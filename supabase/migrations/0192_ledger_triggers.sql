-- =============================================================================
-- ledger: triggers (#1119)
-- guard_append_only, and two commit-time checks, each created on every table it reads under one name, that
-- tie a settled refund or paid payout to its ledger entry. They replace
-- chk_refunds_settled_shape and chk_payouts_payment / chk_payouts_paid_shape:
-- the ledger entry points at the refund or payout now, not the other way.
-- The ledger is append-only, so only its inserts are watched.
-- =============================================================================

CREATE TRIGGER guard_append_only
  BEFORE UPDATE OR DELETE ON ledger
  FOR EACH ROW EXECUTE FUNCTION guard_append_only();

CREATE CONSTRAINT TRIGGER trg_refunds_booked
  AFTER INSERT OR UPDATE ON refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_refund_booked();

CREATE CONSTRAINT TRIGGER trg_refunds_booked
  AFTER INSERT OR UPDATE ON checkout_refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_refund_booked();

CREATE CONSTRAINT TRIGGER trg_refunds_booked
  AFTER INSERT ON ledger
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_refund_booked();

CREATE CONSTRAINT TRIGGER trg_payouts_booked
  AFTER INSERT OR UPDATE ON payouts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_payout_booked();

CREATE CONSTRAINT TRIGGER trg_payouts_booked
  AFTER INSERT ON ledger
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_payout_booked();
