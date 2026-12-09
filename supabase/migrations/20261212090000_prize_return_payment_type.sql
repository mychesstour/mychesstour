-- =============================================================================
-- A ledger type for prize pool money returned to its funders (#610).
--
-- Its own file because a value added to an enum can't be used in the
-- transaction that adds it, and the next migration (prize_pool_returns) uses
-- it in tournament_payout_summary. The CLI runs each file in its own
-- transaction.
--
--   prize_return  money paid back out of a platform-distributed prize pool to
--     a funder: a CHIP Collect partial refund of the funder's prize_funding
--     purchase, or a return recorded by hand. Booked by settle_prize_return
--     and record_manual_prize_return. It drains prize_pool_balance_cents and,
--     like the other prize types, never touches net_payout_cents.
-- =============================================================================

ALTER TYPE payment_type ADD VALUE IF NOT EXISTS 'prize_return';
