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
  SELECT '2026-12-09'::varchar(20);
$$;

-- Append-only tables: refuses UPDATE and DELETE, for the server too. A change
-- made by a foreign key action (pg_trigger_depth() > 1) is let through, so a
-- parent's delete still cascades and a deleted account's id is still set
-- NULL. Shared by every append-only table.
CREATE FUNCTION guard_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'APPEND_ONLY: % rows are never changed or deleted', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_append_only() FROM PUBLIC, anon, authenticated;
