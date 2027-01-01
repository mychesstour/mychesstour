-- =============================================================================
-- tournament_schedules: functions (#1105)
-- =============================================================================

-- The instant a tournament is considered finished; the automatic payout is
-- due a hold period after it. end_date is a calendar date at the venue, so
-- its end is local midnight at the close of that day, read
-- `AT TIME ZONE tournaments.timezone` (DST-safe, per tournament). Never
-- compare against current_date instead: that is the server's UTC date.
-- A tournament with a schedule ends when its last item does, used only when
-- that falls on end_date at the venue. The schedule's times are wall-clock
-- times, so the comparison is on wall clocks and the result is converted
-- once. Not SECURITY DEFINER, so the planner can inline it.
CREATE FUNCTION tournament_end_instant(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT max(s.ends_at)
       FROM tournament_schedules s
      WHERE s.tournament_id = t.id
     HAVING max(s.ends_at) >= t.end_date::timestamp
        AND max(s.ends_at) <= (t.end_date + 1)::timestamp),
    (t.end_date + 1)::timestamp
  ) AT TIME ZONE t.timezone
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;

-- Replaces the whole schedule in one transaction (#524). p_items is a JSON
-- array of {title, starts_at, ends_at}, times as wall-clock times at the
-- venue (an offset in the string is ignored); the array order is ignored and
-- items are stored in start order (ties by end, then title). An empty array
-- clears it. Returns the number of items.
-- Refuses with FORBIDDEN (42501) when p_user_id lacks tournament.update, and (P0001):
--   SCHEDULE_LOCKED: cancelled | started
--   SCHEDULE_INVALID: too_many | title | times | order | outside_dates | overlap
-- overlap is an item that starts before an earlier one ends, where earlier
-- means any item that starts first. Back-to-back items are fine (#1225).
-- The app checks the same rules first and shows them per row; these are the
-- backstop for any other writer.
CREATE FUNCTION replace_tournament_schedule(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_items         jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t      tournaments%ROWTYPE;
  v_first  timestamp;
  v_last   timestamp;
  v_item   jsonb;
  v_title  text;
  v_starts timestamp;
  v_ends   timestamp;
  v_count  integer;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_t.organization_id, 'tournament.update');

  IF v_t.status = 'cancelled' THEN
    RAISE EXCEPTION 'SCHEDULE_LOCKED: cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF (now() AT TIME ZONE v_t.timezone)::date >= v_t.start_date THEN
    RAISE EXCEPTION 'SCHEDULE_LOCKED: started' USING ERRCODE = 'P0001';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: times' USING ERRCODE = 'P0001';
  END IF;
  v_count := jsonb_array_length(p_items);
  IF v_count > 50 THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: too_many' USING ERRCODE = 'P0001';
  END IF;
  IF v_count > 0 AND (v_t.start_date IS NULL OR v_t.end_date IS NULL) THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: outside_dates' USING ERRCODE = 'P0001';
  END IF;

  v_first := v_t.start_date::timestamp;
  v_last  := (v_t.end_date + 1)::timestamp;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_title := btrim(coalesce(v_item->>'title', ''));
    IF v_title = '' OR length(v_title) > 120 THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: title' USING ERRCODE = 'P0001';
    END IF;
    BEGIN
      v_starts := (v_item->>'starts_at')::timestamp;
      v_ends   := (v_item->>'ends_at')::timestamp;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: times' USING ERRCODE = 'P0001';
    END;
    IF v_starts IS NULL OR v_ends IS NULL THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: times' USING ERRCODE = 'P0001';
    END IF;
    IF v_ends < v_starts THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: order' USING ERRCODE = 'P0001';
    END IF;
    IF v_starts < v_first OR v_ends > v_last THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: outside_dates' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT i.starts_at,
             max(i.ends_at) OVER (
               ORDER BY i.starts_at, i.ends_at
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ) AS earlier_end
      FROM (
        SELECT (e->>'starts_at')::timestamp AS starts_at,
               (e->>'ends_at')::timestamp AS ends_at
        FROM jsonb_array_elements(p_items) AS e
      ) i
    ) o
    WHERE o.starts_at < o.earlier_end
  ) THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: overlap' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM tournament_schedules WHERE tournament_id = p_tournament_id;

  INSERT INTO tournament_schedules (tournament_id, title, starts_at, ends_at, sort_order)
  SELECT p_tournament_id, i.title, i.starts_at, i.ends_at,
         (row_number() OVER (ORDER BY i.starts_at, i.ends_at, i.title) - 1)::smallint
  FROM (
    SELECT btrim(e->>'title') AS title,
           (e->>'starts_at')::timestamp AS starts_at,
           (e->>'ends_at')::timestamp AS ends_at
    FROM jsonb_array_elements(p_items) AS e
  ) i;

  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION replace_tournament_schedule(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION replace_tournament_schedule(uuid, uuid, jsonb) TO service_role;

-- Items follow the start date, by whole days on the venue's wall clock, so
-- "Round 1, 9:00" stays at 9:00 on the matching day of the new dates. Runs
-- for every start_date change: an approved reschedule (#592) moves the
-- schedule without the organizer re-entering it. Clearing the dates clears
-- the schedule.
CREATE FUNCTION shift_tournament_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.start_date IS NULL OR NEW.end_date IS NULL THEN
    DELETE FROM tournament_schedules WHERE tournament_id = NEW.id;
    RETURN NULL;
  END IF;
  IF OLD.start_date IS NULL OR NEW.start_date = OLD.start_date THEN
    RETURN NULL;
  END IF;

  UPDATE tournament_schedules
  SET starts_at = starts_at + (NEW.start_date - OLD.start_date) * interval '1 day',
      ends_at   = ends_at   + (NEW.start_date - OLD.start_date) * interval '1 day'
  WHERE tournament_id = NEW.id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION shift_tournament_schedule() FROM PUBLIC, anon, authenticated;

-- At commit, every item of a published tournament is inside its dates
-- (trg_tournament_schedules_dates), whichever of the two changed. A draft's
-- dates can move first; publishing it is checked.
CREATE FUNCTION check_tournament_schedule_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := (to_jsonb(NEW) ->> CASE WHEN TG_TABLE_NAME = 'tournaments' THEN 'id' ELSE 'tournament_id' END)::uuid;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM tournaments t
    JOIN tournament_schedules s ON s.tournament_id = t.id
    WHERE t.id = v_id
      AND t.status = 'published'
      AND (s.starts_at < t.start_date::timestamp OR s.ends_at > (t.end_date + 1)::timestamp)
  ) THEN
    RAISE EXCEPTION 'SCHEDULE_OUTSIDE_DATES: tournament % has schedule items outside its dates', v_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_schedule_dates() FROM PUBLIC, anon, authenticated;

-- At commit, for a tournament a statement touched (through its fees or its
-- registration_deadline), every fee's periods fit the tournament
-- (trg_tournament_entry_fees_periods):
--   early_bird_until <= registration_deadline,
--   late_from 24 to 72 hours before registration_deadline; a late price a
--   published tournament has already started may be further from it, because
--   the deadline can move later after that (shift_tournament_late_fees).
-- A draft without a deadline yet skips the comparisons it can't make.
CREATE FUNCTION check_tournament_entry_fee_periods()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id       uuid := (to_jsonb(NEW) ->> CASE WHEN TG_TABLE_NAME = 'tournaments' THEN 'id' ELSE 'tournament_id' END)::uuid;
  v_deadline timestamptz;
  v_status   tournament_status;
  v_fee      smallint;
BEGIN
  SELECT registration_deadline, status INTO v_deadline, v_status FROM tournaments WHERE id = v_id;

  SELECT f.id INTO v_fee
  FROM tournament_entry_fees f
  WHERE f.tournament_id = v_id
    AND (f.early_bird_until > v_deadline
         OR (f.late_from < v_deadline - interval '72 hours'
             AND NOT (v_status = 'published' AND f.late_from <= now()))
         OR f.late_from > v_deadline - interval '24 hours')
  ORDER BY f.id
  LIMIT 1;

  IF v_fee IS NOT NULL THEN
    RAISE EXCEPTION 'ENTRY_FEE_PERIODS: fee % of tournament % has an early bird after the registration deadline, or a late period that does not start 24 to 72 hours before it',
      v_fee, v_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_entry_fee_periods() FROM PUBLIC, anon, authenticated;

-- The late price keeps its distance from the registration deadline: moving
-- the deadline moves every fee's late_from by the same amount, also once the
-- fees are frozen (#1104), because the deadline stays editable until the
-- start. Once a published tournament's late price has started it stays on:
-- players have paid it, and moving it would let later ones pay less. An
-- approved reschedule moves the fees itself.
CREATE FUNCTION shift_tournament_late_fees()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_shift   interval := NEW.registration_deadline - OLD.registration_deadline;
  -- Fees whose late price started by then keep it.
  v_started timestamptz := CASE WHEN OLD.status = 'published' THEN now() ELSE '-infinity' END;
BEGIN
  IF v_shift IS NULL
     OR COALESCE(current_setting('app.reschedule_tournament_id', true), '') = NEW.id::text THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM tournament_entry_fees
    WHERE tournament_id = NEW.id AND late_from > v_started AND early_bird_until > late_from + v_shift
  ) THEN
    RAISE EXCEPTION 'ENTRY_FEE_PERIODS: the new deadline of tournament % starts the late price before the early bird ends', NEW.id
      USING ERRCODE = '23514';
  END IF;

  UPDATE tournament_entry_fees
  SET late_from = late_from + v_shift
  WHERE tournament_id = NEW.id AND late_from > v_started;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION shift_tournament_late_fees() FROM PUBLIC, anon, authenticated;

-- At commit, a published tournament's registration closes at least 1 hour
-- before its first schedule item, read at the venue
-- (trg_tournaments_deadline_before_schedule). A draft can be saved in any
-- state; publishing checks it.
CREATE FUNCTION check_tournament_deadline_before_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := (to_jsonb(NEW) ->> CASE WHEN TG_TABLE_NAME = 'tournaments' THEN 'id' ELSE 'tournament_id' END)::uuid;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM tournaments t
    WHERE t.id = v_id
      AND t.status = 'published'
      AND t.registration_deadline >
          (SELECT min(s.starts_at) FROM tournament_schedules s WHERE s.tournament_id = t.id)
            AT TIME ZONE t.timezone - interval '1 hour'
  ) THEN
    RAISE EXCEPTION 'REGISTRATION_DEADLINE_LATE: registration for tournament % must close at least 1 hour before its first schedule item', v_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_deadline_before_schedule() FROM PUBLIC, anon, authenticated;
