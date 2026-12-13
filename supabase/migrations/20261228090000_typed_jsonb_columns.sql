-- =============================================================================
-- Split fixed-shape jsonb columns into typed columns (#956, from the #861
-- review). jsonb stays for open-ended lists and maps (entry fees, prizes,
-- restrictions, org links).
--
--   player_profiles.fide_rating {standard, rapid, blitz}
--     -> fide_standard_rating, fide_rapid_rating, fide_blitz_rating (smallint)
--
--   tournaments.format {type, rounds, system}
--     -> format_type (enum tournament_format_type: classical, rapid, blitz),
--        rounds (smallint, > 0), pairing_system (enum: swiss, round_robin,
--        knockout). All three stay NULL on a draft that hasn't set them. The
--        wizard used to store its labels ('Rapid', 'Round Robin'), so values
--        are matched case-insensitively with spaces read as underscores;
--        an empty or unknown value becomes NULL, and rounds of 0 (the draft
--        default) becomes NULL.
--
--   tournaments.time_control {base_minutes, increment_seconds, delay_seconds}
--     -> three smallint columns, NOT NULL DEFAULT 0, each >= 0. A missing key
--        was 0 before.
--
--   bug_reports.context {path, user_agent, viewport, app_version,
--   environment, sentry_event_id}
--     -> path, viewport, user_agent, app_version and sentry_event_id columns.
--        environment is dropped: each environment has its own database.
--
-- guard_paid_fields still reports the locked fields as 'format' and
-- 'time_control', the names the app's edit policy uses.
-- search_archived_tournaments returns the new columns instead of the jsonb.
-- =============================================================================

CREATE TYPE tournament_format_type AS ENUM ('classical', 'rapid', 'blitz');
CREATE TYPE pairing_system AS ENUM ('swiss', 'round_robin', 'knockout');

-- ---- player_profiles.fide_rating --------------------------------------------

ALTER TABLE player_profiles
  ADD COLUMN fide_standard_rating smallint,
  ADD COLUMN fide_rapid_rating    smallint,
  ADD COLUMN fide_blitz_rating    smallint;

UPDATE player_profiles
   SET fide_standard_rating = (fide_rating->>'standard')::numeric::smallint,
       fide_rapid_rating    = (fide_rating->>'rapid')::numeric::smallint,
       fide_blitz_rating    = (fide_rating->>'blitz')::numeric::smallint
 WHERE fide_rating IS NOT NULL;

ALTER TABLE player_profiles DROP COLUMN fide_rating;

-- ---- tournaments.format and tournaments.time_control ------------------------

ALTER TABLE tournaments
  ADD COLUMN format_type       tournament_format_type,
  ADD COLUMN rounds            smallint,
  ADD COLUMN pairing_system    pairing_system,
  ADD COLUMN base_minutes      smallint NOT NULL DEFAULT 0,
  ADD COLUMN increment_seconds smallint NOT NULL DEFAULT 0,
  ADD COLUMN delay_seconds     smallint NOT NULL DEFAULT 0;

UPDATE tournaments t
   SET format_type = CASE WHEN lower(btrim(t.format->>'type')) IN ('classical', 'rapid', 'blitz')
                          THEN lower(btrim(t.format->>'type'))::tournament_format_type END,
       pairing_system = CASE WHEN replace(lower(btrim(t.format->>'system')), ' ', '_')
                                  IN ('swiss', 'round_robin', 'knockout')
                             THEN replace(lower(btrim(t.format->>'system')), ' ', '_')::pairing_system END,
       rounds = NULLIF(CASE WHEN t.format->>'rounds' ~ '^\d{1,4}$'
                            THEN (t.format->>'rounds')::smallint END, 0),
       base_minutes      = COALESCE(CASE WHEN t.time_control->>'base_minutes' ~ '^\d{1,4}$'
                                         THEN (t.time_control->>'base_minutes')::smallint END, 0),
       increment_seconds = COALESCE(CASE WHEN t.time_control->>'increment_seconds' ~ '^\d{1,4}$'
                                         THEN (t.time_control->>'increment_seconds')::smallint END, 0),
       delay_seconds     = COALESCE(CASE WHEN t.time_control->>'delay_seconds' ~ '^\d{1,4}$'
                                         THEN (t.time_control->>'delay_seconds')::smallint END, 0);

ALTER TABLE tournaments
  ADD CONSTRAINT chk_tournaments_rounds_positive CHECK (rounds > 0),
  ADD CONSTRAINT chk_tournaments_base_minutes CHECK (base_minutes >= 0),
  ADD CONSTRAINT chk_tournaments_increment_seconds CHECK (increment_seconds >= 0),
  ADD CONSTRAINT chk_tournaments_delay_seconds CHECK (delay_seconds >= 0);

CREATE OR REPLACE FUNCTION public.guard_tournament_paid_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_changed text[] := ARRAY[]::text[];
  v_rescheduling boolean :=
    COALESCE(current_setting('app.reschedule_tournament_id', true), '') = NEW.id::text;
BEGIN
  -- What it costs and what can be won.
  IF NEW.entry_fees IS DISTINCT FROM OLD.entry_fees
     AND NOT (v_rescheduling AND entry_fees_without_validity(NEW.entry_fees) IS NOT DISTINCT FROM entry_fees_without_validity(OLD.entry_fees)) THEN
    v_changed := array_append(v_changed, 'entry_fees');
  END IF;
  IF NEW.prizes IS DISTINCT FROM OLD.prizes THEN
    v_changed := array_append(v_changed, 'prizes');
  END IF;
  -- Increase-only: a raise opens more places and is allowed. (NOT NULL, so a
  -- plain comparison is enough.)
  IF NEW.max_participants < OLD.max_participants THEN
    v_changed := array_append(v_changed, 'max_participants (can only increase)');
  END IF;
  -- Who the money goes to. Players who paid did so knowing who was running the
  -- event, so a nomination still unaccepted at the first payment simply lapses:
  -- the payout stays with the organizing org.
  IF NEW.beneficiary_organization_id IS DISTINCT FROM OLD.beneficiary_organization_id THEN
    v_changed := array_append(v_changed, 'beneficiary_organization_id');
  END IF;
  IF NEW.beneficiary_accepted_at IS DISTINCT FROM OLD.beneficiary_accepted_at THEN
    v_changed := array_append(v_changed, 'beneficiary_accepted_at');
  END IF;
  -- When and where. Moving the dates after taking payment goes through an
  -- approved reschedule (review_tournament_reschedule), never an edit.
  IF NEW.start_date IS DISTINCT FROM OLD.start_date AND NOT v_rescheduling THEN
    v_changed := array_append(v_changed, 'start_date');
  END IF;
  IF NEW.end_date IS DISTINCT FROM OLD.end_date AND NOT v_rescheduling THEN
    v_changed := array_append(v_changed, 'end_date');
  END IF;
  IF NEW.venue_country IS DISTINCT FROM OLD.venue_country THEN
    v_changed := array_append(v_changed, 'venue_country');
  END IF;
  IF NEW.venue_state IS DISTINCT FROM OLD.venue_state THEN
    v_changed := array_append(v_changed, 'venue_state');
  END IF;
  IF NEW.timezone IS DISTINCT FROM OLD.timezone THEN
    v_changed := array_append(v_changed, 'timezone');
  END IF;
  -- What kind of event, and who may enter.
  IF (NEW.format_type, NEW.rounds, NEW.pairing_system)
     IS DISTINCT FROM (OLD.format_type, OLD.rounds, OLD.pairing_system) THEN
    v_changed := array_append(v_changed, 'format');
  END IF;
  IF (NEW.base_minutes, NEW.increment_seconds, NEW.delay_seconds)
     IS DISTINCT FROM (OLD.base_minutes, OLD.increment_seconds, OLD.delay_seconds) THEN
    v_changed := array_append(v_changed, 'time_control');
  END IF;
  IF NEW.is_fide_rated IS DISTINCT FROM OLD.is_fide_rated THEN
    v_changed := array_append(v_changed, 'is_fide_rated');
  END IF;
  IF NEW.is_mcf_rated IS DISTINCT FROM OLD.is_mcf_rated THEN
    v_changed := array_append(v_changed, 'is_mcf_rated');
  END IF;
  IF NEW.restrictions IS DISTINCT FROM OLD.restrictions THEN
    v_changed := array_append(v_changed, 'restrictions');
  END IF;

  IF array_length(v_changed, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = NEW.id
      AND p.type = 'registration'
      AND p.status = 'paid'
  ) THEN
    RAISE EXCEPTION
      'tournament % has paid registrations; these fields are locked: %',
      NEW.id, array_to_string(v_changed, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

DROP FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer);

ALTER TABLE tournaments DROP COLUMN format, DROP COLUMN time_control;

CREATE FUNCTION public.search_archived_tournaments(p_query text DEFAULT NULL::text, p_state text DEFAULT NULL::text, p_format text DEFAULT NULL::text, p_year integer DEFAULT NULL::integer, p_limit integer DEFAULT 24, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, slug text, name text, venue_name text, venue_state text, venue_country text, timezone text, start_date date, end_date date, format_type tournament_format_type, rounds smallint, pairing_system pairing_system, base_minutes smallint, increment_seconds smallint, delay_seconds smallint, is_fide_rated boolean, is_mcf_rated boolean, organization_name text, total_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH pattern AS (
    SELECT CASE
      WHEN nullif(btrim(p_query), '') IS NULL THEN NULL
      ELSE '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    END AS pat
  )
  SELECT t.id, t.slug::text, t.name::text, t.venue_name::text, t.venue_state::text,
         t.venue_country::text, t.timezone::text, t.start_date, t.end_date,
         t.format_type, t.rounds, t.pairing_system,
         t.base_minutes, t.increment_seconds, t.delay_seconds, t.is_fide_rated, t.is_mcf_rated,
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
    AND (nullif(p_format, '') IS NULL OR t.format_type::text = lower(p_format))
    AND (p_year IS NULL OR extract(year FROM t.end_date) = p_year)
  ORDER BY t.end_date DESC, t.id
  LIMIT least(greatest(coalesce(p_limit, 24), 1), 100)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$function$;

REVOKE EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer)
  TO service_role;

-- ---- bug_reports.context ----------------------------------------------------

ALTER TABLE bug_reports
  ADD COLUMN path            text,
  ADD COLUMN viewport        text,
  ADD COLUMN user_agent      text,
  ADD COLUMN app_version     text,
  ADD COLUMN sentry_event_id text;

UPDATE bug_reports
   SET path            = context->>'path',
       viewport        = context->>'viewport',
       user_agent      = context->>'user_agent',
       app_version     = context->>'app_version',
       sentry_event_id = context->>'sentry_event_id'
 WHERE context <> '{}'::jsonb;

ALTER TABLE bug_reports DROP COLUMN context;
