-- =============================================================================
-- Organizer Agreement 2026-12-07 (#854, part of #850).
--
-- Clause 3 now describes an 8% commission that is always deducted from the
-- organizer's revenue, instead of a commission of up to 10% the organizer could
-- absorb, pass on or split, and adds how the rate may change: an increase takes
-- effect no earlier than 4 weeks after organizers are emailed, a reduction may
-- take effect immediately, and a tournament's rate is fixed when it is
-- published. Clauses 7 and 10 follow.
--
-- current_organizer_agreement_version() is the SQL twin of
-- ORGANIZER_AGREEMENT_VERSION in src/lib/reference/legal.ts
-- (src/lib/reference/__tests__/legal.test.ts checks that the last definition
-- across the migrations matches it). Raising it makes every organization's
-- stored agreement_version stale, so the money functions refuse them and
-- AgreementGate asks an owner or admin to accept the new version.
--
-- The Agreement is still treated as at its first version: its single history
-- entry is re-dated rather than a second one added. No organization outside
-- staging has accepted 2026-11-20, so there is no accepted wording to archive
-- yet (#670).
-- =============================================================================

CREATE OR REPLACE FUNCTION current_organizer_agreement_version()
RETURNS varchar(20)
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT '2026-12-07'::varchar(20);
$$;
