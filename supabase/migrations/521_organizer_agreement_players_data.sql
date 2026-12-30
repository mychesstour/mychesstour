-- =============================================================================
-- 521 — A new Organizer Agreement version (#1181)
--
-- An organizer uses players' personal data only to run the tournament, can
-- export the participant list until its results are final, and then deletes the
-- copies. Every organization accepts the new version before its next payout.
-- =============================================================================

CREATE OR REPLACE FUNCTION current_organizer_agreement_version()
RETURNS varchar(20)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT '2026-12-30'::varchar(20);
$$;
