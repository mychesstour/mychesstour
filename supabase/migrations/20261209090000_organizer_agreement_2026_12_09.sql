-- =============================================================================
-- Organizer Agreement 2026-12-09 (#893, part of #452).
--
-- The Agreement is now published in Bahasa Malaysia as well as English, and a
-- new clause 16 says the English version prevails where the two differ. The
-- terms themselves are unchanged.
--
-- current_organizer_agreement_version() is the SQL twin of
-- ORGANIZER_AGREEMENT_VERSION in src/lib/reference/legal.ts
-- (src/lib/reference/__tests__/legal.test.ts checks that the last definition
-- across the migrations matches it). Raising it makes every organization's
-- stored agreement_version stale, so the money functions refuse them and
-- AgreementGate asks an owner or admin to accept the new version.
--
-- The Agreement is still treated as at its first version: its single history
-- entry is re-dated rather than a second one added.
-- =============================================================================

CREATE OR REPLACE FUNCTION current_organizer_agreement_version()
RETURNS varchar(20)
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT '2026-12-09'::varchar(20);
$$;
