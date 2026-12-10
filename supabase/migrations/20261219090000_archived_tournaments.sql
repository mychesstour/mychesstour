-- =============================================
-- Archived tournaments (#620)
--
-- The tournament list shows tournaments that ended up to 30 days ago at their
-- venue (PAST_WINDOW_DAYS / isPubliclyListed in src/lib/tournaments/listing.ts).
-- Older ones are archived: kept out of the list, the sitemap and search engines,
-- and findable on /tournaments/archived.
--
-- tournament_is_archived is the SQL side of that same rule, and the 30 here
-- must match PAST_WINDOW_DAYS. Both sides are pinned by tests at the boundary:
-- supabase/tests/archived_tournaments.sql and src/lib/tournaments/__tests__.
-- The day is the venue's, like everywhere else: a GMT+9 venue archives an
-- hour before a GMT+8 one that ended the same day.
--
-- Cancelled tournaments are not archived; they are left out entirely (only
-- published tournaments are listed anywhere public).
-- =============================================

CREATE OR REPLACE FUNCTION tournament_is_archived(p_end_date date, p_timezone text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_end_date < ((now() AT TIME ZONE p_timezone)::date - 30);
$$;

-- Archive ordering is newest end first, over published tournaments only.
CREATE INDEX IF NOT EXISTS idx_tournaments_published_end_desc
  ON tournaments (end_date DESC, id)
  WHERE status = 'published';

-- =============================================
-- search_archived_tournaments
--
-- One page of archived tournaments, newest end first, with the total number of
-- matches on every row (total_count) for the pager. Filters are optional:
--   p_query  — part of the tournament's or the organizer's name (case-insensitive;
--              % and _ are matched literally)
--   p_state  — the venue's state, exactly
--   p_format — format type: rapid, blitz or classical
--   p_year   — the year the tournament ended
-- p_limit is clamped to 1..100.
--
-- The end_date bound before tournament_is_archived is a superset of it (no
-- venue's day is more than one day off UTC's), there so the index narrows the
-- scan; tournament_is_archived then decides exactly. Not SECURITY DEFINER: the
-- app calls it with the service role.
-- =============================================
CREATE OR REPLACE FUNCTION search_archived_tournaments(
  p_query text DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_format text DEFAULT NULL,
  p_year integer DEFAULT NULL,
  p_limit integer DEFAULT 24,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  slug text,
  name text,
  venue_name text,
  venue_state text,
  venue_country text,
  timezone text,
  start_date date,
  end_date date,
  format jsonb,
  time_control jsonb,
  is_fide_rated boolean,
  is_mcf_rated boolean,
  organization_name text,
  total_count bigint
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH pattern AS (
    SELECT CASE
      WHEN nullif(btrim(p_query), '') IS NULL THEN NULL
      ELSE '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    END AS pat
  )
  SELECT t.id, t.slug::text, t.name::text, t.venue_name::text, t.venue_state::text,
         t.venue_country::text, t.timezone::text, t.start_date, t.end_date,
         t.format, t.time_control, t.is_fide_rated, t.is_mcf_rated,
         o.name::text, count(*) OVER ()
  FROM tournaments t
  LEFT JOIN organizations o ON o.id = t.organization_id
  CROSS JOIN pattern p
  WHERE t.status = 'published'
    AND t.slug IS NOT NULL
    AND t.end_date < (now() AT TIME ZONE 'UTC')::date - 29
    AND tournament_is_archived(t.end_date, t.timezone)
    AND (p.pat IS NULL OR t.name ILIKE p.pat OR o.name ILIKE p.pat)
    AND (nullif(p_state, '') IS NULL OR t.venue_state = p_state)
    AND (nullif(p_format, '') IS NULL OR t.format->>'type' = lower(p_format))
    AND (p_year IS NULL OR extract(year FROM t.end_date) = p_year)
  ORDER BY t.end_date DESC, t.id
  LIMIT least(greatest(coalesce(p_limit, 24), 1), 100)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$$;

REVOKE EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer)
  TO service_role;
