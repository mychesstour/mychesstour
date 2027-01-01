-- =============================================================================
-- tournaments: functions (#1102)
-- count_taken_seats comes with payments (#1112); assert_tournament_capacity
-- and guard_tournament_seats_taken call it, and guard_tournament_paid_fields
-- reads payments and checkout_attempts, all resolved when they run.
-- =============================================================================

-- Whether a birth date meets an age rule, a tournament's or an age_based
-- fee's (0117): p_min_age inclusive, p_max_age exclusive, NULL for no bound,
-- at the age p_cutoff gives for the start date. On january_1 the top is
-- judged the day before, so turning p_max_age on 1 January still counts as
-- under it. False without a birth date or a cutoff.
CREATE FUNCTION meets_age_rule(
  p_date_of_birth date,
  p_cutoff        age_cutoff,
  p_start_date    date,
  p_min_age       smallint,
  p_max_age       smallint
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (p_min_age IS NULL
      OR date_part('year', age(c.cutoff::timestamp, p_date_of_birth::timestamp)) >= p_min_age)
    AND (p_max_age IS NULL
      OR date_part('year', age(
           (c.cutoff - CASE WHEN p_cutoff = 'january_1' THEN 1 ELSE 0 END)::timestamp,
           p_date_of_birth::timestamp)) < p_max_age)
    AND p_date_of_birth IS NOT NULL
    AND c.cutoff IS NOT NULL,
    false)
  FROM (
    SELECT CASE p_cutoff
             WHEN 'january_1'   THEN make_date(date_part('year', p_start_date)::integer, 1, 1)
             WHEN 'december_31' THEN make_date(date_part('year', p_start_date)::integer, 12, 31)
             WHEN 'birthday'    THEN p_start_date
           END AS cutoff
  ) c;
$$;

REVOKE EXECUTE ON FUNCTION meets_age_rule(date, age_cutoff, date, smallint, smallint) FROM PUBLIC, anon, authenticated;

-- Freezes the fields that define what players paid for once anyone has paid
-- (a line of a 'paid' checkout attempt for this tournament):
--   when and where   start_date, end_date (except in an approved reschedule,
--                    which sets app.reschedule_tournament_id), venue_country,
--                    venue_state, timezone;
--   what kind        format; the time control and its category;
--                    is_fide_rated, is_national_rated;
--   who may enter    max_rating, min_age, max_age, nationality, gender, and
--                    age_cutoff;
--   capacity         max_participants may only increase: a raise opens more
--                    places. NULL is no limit, so removing the limit is a
--                    raise and setting one where there was none isn't.
-- rounds stays open: organizers set it to the turnout.
-- Entry fees are frozen by replace_tournament_entry_fees (#1104), the payout
-- beneficiary by tournament_details' own rules, prizes by
-- replace_tournament_prizes, which only lets them grow.
-- Named so it fires before guard_seats_taken (same-event triggers run in name
-- order): a decrease after payment reports this lock, not the capacity floor.
CREATE FUNCTION guard_tournament_paid_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed      text[] := ARRAY[]::text[];
  v_rescheduling boolean :=
    COALESCE(current_setting('app.reschedule_tournament_id', true), '') = NEW.id::text;
BEGIN
  IF NEW.max_participants IS NOT NULL
     AND (OLD.max_participants IS NULL OR NEW.max_participants < OLD.max_participants) THEN
    v_changed := array_append(v_changed, 'max_participants (can only increase)');
  END IF;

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

  IF NEW.format IS DISTINCT FROM OLD.format THEN
    v_changed := array_append(v_changed, 'format');
  END IF;
  IF (NEW.time_control_category, NEW.base_minutes, NEW.increment_seconds, NEW.delay_seconds)
     IS DISTINCT FROM
     (OLD.time_control_category, OLD.base_minutes, OLD.increment_seconds, OLD.delay_seconds) THEN
    v_changed := array_append(v_changed, 'time_control');
  END IF;
  IF NEW.is_fide_rated IS DISTINCT FROM OLD.is_fide_rated THEN
    v_changed := array_append(v_changed, 'is_fide_rated');
  END IF;
  IF NEW.is_national_rated IS DISTINCT FROM OLD.is_national_rated THEN
    v_changed := array_append(v_changed, 'is_national_rated');
  END IF;

  IF (NEW.max_rating, NEW.min_age, NEW.max_age, NEW.nationality, NEW.gender)
     IS DISTINCT FROM (OLD.max_rating, OLD.min_age, OLD.max_age, OLD.nationality, OLD.gender) THEN
    v_changed := array_append(v_changed, 'restrictions');
  END IF;
  IF NEW.age_cutoff IS DISTINCT FROM OLD.age_cutoff THEN
    v_changed := array_append(v_changed, 'age_cutoff');
  END IF;

  IF array_length(v_changed, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM payments p
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE p.tournament_id = NEW.id
      AND c.status = 'paid'
  ) THEN
    RAISE EXCEPTION
      'tournament % has paid registrations; these fields are locked: %',
      NEW.id, array_to_string(v_changed, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_tournament_paid_fields() FROM PUBLIC, anon, authenticated;

-- Once published, the registration deadline only moves later: players plan
-- around the date they were shown. An approved reschedule moves it with the
-- dates, either way.
CREATE FUNCTION guard_tournament_deadline_later()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('app.reschedule_tournament_id', true), '') <> NEW.id::text THEN
    RAISE EXCEPTION 'REGISTRATION_DEADLINE_EARLIER: the registration deadline of published tournament % can only move later', NEW.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_tournament_deadline_later() FROM PUBLIC, anon, authenticated;

-- Shared capacity guard. Locks the tournament row, counts the seats taken,
-- and raises if at capacity. A tournament with no max_participants is never
-- full. p_exclude_registration_id lets a resume ignore its own row.
CREATE FUNCTION assert_tournament_capacity(
  p_tournament_id           uuid,
  p_exclude_registration_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max     integer;
  v_current integer;
BEGIN
  SELECT max_participants INTO v_max
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;

  IF v_max IS NULL THEN
    RETURN;
  END IF;

  v_current := count_taken_seats(p_tournament_id, p_exclude_registration_id);

  IF v_current >= v_max THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_current, v_max
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_tournament_capacity(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_tournament_capacity(uuid, uuid) TO service_role;

-- Capacity may not drop below the seats already taken. Settlement doesn't
-- re-check capacity (a player mid-checkout was promised the seat when the
-- hold was taken), so without this an organizer could lower capacity under
-- live holds. Once anyone has paid, guard_tournament_paid_fields makes
-- capacity increase-only anyway; this covers the window before that.
-- The UPDATE has already locked the tournament row by the time this fires,
-- which conflicts with assert_tournament_capacity's FOR UPDATE, so a hold
-- and a decrease serialize. Setting a limit where there was none is a
-- decrease; removing the limit isn't. SECURITY DEFINER so the count isn't
-- filtered by the caller's RLS. The route turns
-- CAPACITY_BELOW_TAKEN into a readable 422.
CREATE FUNCTION guard_tournament_seats_taken()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_taken integer;
BEGIN
  IF NEW.max_participants IS NULL
     OR NEW.max_participants >= OLD.max_participants THEN
    RETURN NEW;
  END IF;

  v_taken := count_taken_seats(NEW.id);

  IF NEW.max_participants < v_taken THEN
    RAISE EXCEPTION
      'CAPACITY_BELOW_TAKEN: % places are already taken; tournament % cannot drop to %',
      v_taken, NEW.id, NEW.max_participants
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_tournament_seats_taken() FROM PUBLIC, anon, authenticated;

-- Whether a tournament ended more than 30 days ago at its venue (#620).
CREATE FUNCTION tournament_is_archived(p_end_date date, p_timezone text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_end_date < ((now() AT TIME ZONE p_timezone)::date - 30);
$$;

-- One page of archived tournaments (published, ended more than 30 days ago
-- at the venue), newest first, with the total count on every row. Filters:
-- a name or organization search (LIKE wildcards in it are literal), state,
-- time control category (p_format: rapid, blitz or classical) and year. The
-- UTC date prefilter is only a cheap first cut; tournament_is_archived
-- decides. Cancelled tournaments aren't archived.
-- Runs with the caller's own rights, and lists only what anyone may read.
CREATE FUNCTION search_archived_tournaments(
  p_query  text DEFAULT NULL,
  p_state  text DEFAULT NULL,
  p_format text DEFAULT NULL,
  p_year   integer DEFAULT NULL,
  p_limit  integer DEFAULT 24,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id                    uuid,
  slug                  text,
  name                  text,
  venue_name            text,
  venue_city            text,
  venue_state           text,
  venue_country         text,
  timezone              text,
  start_date            date,
  end_date              date,
  format                tournament_format,
  rounds                smallint,
  time_control_category time_control_category,
  base_minutes          smallint,
  increment_seconds     smallint,
  delay_seconds         smallint,
  is_fide_rated         boolean,
  is_national_rated     boolean,
  organization_name     text,
  total_count           bigint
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
  SELECT t.id, t.slug::text, t.name::text, t.venue_name::text, t.venue_city::text,
         t.venue_state::text, t.venue_country::text, t.timezone::text, t.start_date, t.end_date,
         t.format, t.rounds, t.time_control_category,
         t.base_minutes, t.increment_seconds, t.delay_seconds, t.is_fide_rated, t.is_national_rated,
         o.name::text, count(*) OVER ()
  FROM tournaments t
  JOIN organizations o ON o.id = t.organization_id
  CROSS JOIN pattern p
  WHERE t.status = 'published'
    AND t.end_date < (now() AT TIME ZONE 'UTC')::date - 29
    AND tournament_is_archived(t.end_date, t.timezone)
    AND (p.pat IS NULL OR t.name ILIKE p.pat OR o.name ILIKE p.pat)
    AND (nullif(p_state, '') IS NULL OR t.venue_state = p_state)
    AND (nullif(p_format, '') IS NULL OR t.time_control_category::text = lower(p_format))
    AND (p_year IS NULL OR extract(year FROM t.end_date) = p_year)
  ORDER BY t.end_date DESC, t.id
  LIMIT least(greatest(coalesce(p_limit, 24), 1), 100)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$$;

REVOKE EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer) TO anon, authenticated, service_role;
