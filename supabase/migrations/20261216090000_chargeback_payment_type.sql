-- =============================================================================
-- Chargebacks (#916), part 1: the ledger type.
--
-- A chargeback is booked as its own payments row (type 'chargeback'), as a
-- refund is. ALTER TYPE ... ADD VALUE can't be used in the transaction that
-- adds it, so the value comes in its own migration, before
-- 20261216090100_chargebacks.sql uses it (as 20261212090000 did for
-- 'prize_return').
-- =============================================================================

ALTER TYPE payment_type ADD VALUE IF NOT EXISTS 'chargeback';
