-- =============================================================================
-- ledger: triggers (#1119)
-- Two commit-time checks, each created on both tables under one name, that
-- tie a settled refund or paid payout to its ledger entry. They replace
-- chk_refunds_settled_shape and chk_payouts_payment / chk_payouts_paid_shape:
-- the ledger entry points at the refund or payout now, not the other way.
-- The ledger is append-only, so only its inserts are watched.
-- =============================================================================

CREATE CONSTRAINT TRIGGER trg_refunds_booked
  AFTER INSERT OR UPDATE ON refunds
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
