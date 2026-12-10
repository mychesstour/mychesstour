-- =============================================================================
-- Rescheduling a paid tournament (#592), part 1: the registration status.
--
-- When an approved reschedule moves a tournament's dates, each paid player
-- chooses to keep their place or take a full refund. A player who takes the
-- refund leaves the tournament: their registration becomes 'withdrawn', which
-- frees the seat (only 'confirmed' rows and live holds count as taken) and
-- takes them off the roster.
--
-- ALTER TYPE ... ADD VALUE can't be used in the transaction that adds it, so
-- the value comes in its own migration, before
-- 20261217090100_reschedule_paid_tournaments.sql uses it.
-- =============================================================================

ALTER TYPE registration_status ADD VALUE IF NOT EXISTS 'withdrawn';
