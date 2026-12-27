-- =============================================================================
-- organizer_agreement_acceptances: functions (#1094)
-- =============================================================================

-- The current Organizer Agreement version: the SQL twin of the app constant
-- in legal.ts. Bump both together when the agreement changes (a migration
-- that replaces this function).
CREATE FUNCTION current_organizer_agreement_version()
RETURNS varchar(20)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT '2026-12-24'::varchar(20);
$$;
