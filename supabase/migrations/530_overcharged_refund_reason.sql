-- =============================================================================
-- A refund reason for part of a fee (#1281)
--
-- 'overcharged': a platform admin gives back part of what a player paid, and
-- the player keeps their place. In a migration of its own because a new enum
-- value can't be used in the transaction that adds it.
-- =============================================================================

ALTER TYPE refund_reason ADD VALUE 'overcharged';
