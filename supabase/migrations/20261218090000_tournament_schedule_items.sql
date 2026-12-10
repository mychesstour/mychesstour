-- =============================================
-- Tournament schedules (#524)
--
-- A tournament had only calendar dates, so players couldn't see when rounds
-- begin and payouts anchored on midnight after the end date. Organizers can now
-- list the agenda: one row per item ("Round 1", "Prize giving"), each with an
-- absolute start and end instant.
--
-- Instants, not local times. The organizer enters wall-clock times at the
-- venue; the app converts them with the tournament's timezone before writing.
-- tournament_end_instant compares ends_at against other instants, so a local
-- time here would put every non-Malaysian venue's payout off by its offset.
--
-- The schedule is optional and editable until the tournament starts, after a
-- payment too: the dates are what a player paid for, and they stay locked; the
-- times inside those days are logistics, like the hall at the venue.
--
-- Every item lies inside the tournament's dates at the venue (from midnight on
-- start_date to midnight after end_date). replace_tournament_schedule, the only
-- writer, checks that. When the start date moves (an edit before payment, or an
-- approved reschedule, #592) the items move with it by the same number of days,
-- keeping their wall-clock times. If the tournament got shorter, items can land
-- past the new end. tournament_end_instant ignores a schedule whose last item
-- doesn't end on the final day, and the organizer is shown the items to fix.
-- =============================================

CREATE TABLE tournament_schedule_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  title         varchar(120) NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  sort_order    smallint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_schedule_title CHECK (btrim(title) <> ''),
  CONSTRAINT chk_schedule_order CHECK (ends_at >= starts_at),
  CONSTRAINT chk_schedule_sort_order CHECK (sort_order >= 0),
  CONSTRAINT uniq_schedule_sort_order UNIQUE (tournament_id, sort_order)
);

COMMENT ON TABLE tournament_schedule_items IS
  'A tournament''s agenda (#524). starts_at/ends_at are absolute instants; the app reads them at the venue''s timezone. Written only by replace_tournament_schedule.';

CREATE TRIGGER set_updated_at BEFORE UPDATE ON tournament_schedule_items
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON tournament_schedule_items
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- Readable wherever its tournament is: the subquery runs under the tournaments
-- policies, so a published tournament's schedule is public and a draft's is
-- visible to its organization and platform admins only.
ALTER TABLE tournament_schedule_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Schedule items are visible with their tournament"
ON tournament_schedule_items FOR SELECT
USING (
  EXISTS (SELECT 1 FROM tournaments t WHERE t.id = tournament_schedule_items.tournament_id)
);

REVOKE INSERT, UPDATE, DELETE ON tournament_schedule_items FROM anon, authenticated;

-- =============================================
-- replace_tournament_schedule
--
-- Replaces the whole schedule in one transaction. p_items is a JSON array of
-- { title, starts_at, ends_at }; the array order is ignored and items are
-- stored in start order (ties by end, then title). An empty array clears it.
--
-- Refuses (P0001):
--   SCHEDULE_LOCKED: cancelled | started
--   SCHEDULE_INVALID: too_many | title | times | order | outside_dates
-- The app checks the same rules first and shows them per row; these are the
-- backstop for any other writer.
-- =============================================
CREATE OR REPLACE FUNCTION replace_tournament_schedule(
  p_tournament_id uuid,
  p_items jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t tournaments%ROWTYPE;
  v_first timestamptz;
  v_last timestamptz;
  v_item jsonb;
  v_title text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_count integer;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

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

  v_first := v_t.start_date::timestamp AT TIME ZONE v_t.timezone;
  v_last := (v_t.end_date + 1)::timestamp AT TIME ZONE v_t.timezone;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_title := btrim(coalesce(v_item->>'title', ''));
    IF v_title = '' OR length(v_title) > 120 THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: title' USING ERRCODE = 'P0001';
    END IF;
    BEGIN
      v_starts := (v_item->>'starts_at')::timestamptz;
      v_ends := (v_item->>'ends_at')::timestamptz;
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

  DELETE FROM tournament_schedule_items WHERE tournament_id = p_tournament_id;

  INSERT INTO tournament_schedule_items (tournament_id, title, starts_at, ends_at, sort_order)
  SELECT p_tournament_id, i.title, i.starts_at, i.ends_at,
         (row_number() OVER (ORDER BY i.starts_at, i.ends_at, i.title) - 1)::smallint
  FROM (
    SELECT btrim(e->>'title') AS title,
           (e->>'starts_at')::timestamptz AS starts_at,
           (e->>'ends_at')::timestamptz AS ends_at
    FROM jsonb_array_elements(p_items) AS e
  ) i;

  RETURN v_count;
END;
$$;

-- =============================================
-- Items follow the start date.
--
-- Shifted by whole days at the venue's wall clock, so "Round 1, 9:00" stays at
-- 9:00 on the matching day of the new dates, across a DST change too. Runs for
-- every start_date change: an approved reschedule (#592) moves the schedule
-- without the organizer re-entering it, and the edit wizard saves the schedule
-- it shows straight after the dates anyway.
-- =============================================
CREATE OR REPLACE FUNCTION shift_tournament_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := NEW.start_date - OLD.start_date;
BEGIN
  UPDATE tournament_schedule_items
  SET starts_at = ((starts_at AT TIME ZONE NEW.timezone) + v_days * interval '1 day') AT TIME ZONE NEW.timezone,
      ends_at   = ((ends_at   AT TIME ZONE NEW.timezone) + v_days * interval '1 day') AT TIME ZONE NEW.timezone
  WHERE tournament_id = NEW.id;
  RETURN NULL;
END;
$$;

CREATE TRIGGER shift_tournament_schedule
AFTER UPDATE OF start_date ON tournaments
FOR EACH ROW
WHEN (OLD.start_date IS DISTINCT FROM NEW.start_date)
EXECUTE FUNCTION shift_tournament_schedule();

-- =============================================
-- tournament_end_instant: the schedule branch (the seam 006 left for #524)
--
-- The last item's end, when that end falls on the final day at the venue (or
-- exactly at midnight closing it). Otherwise the schedule doesn't describe the
-- last day — no items, items that a shortened reschedule pushed past the end,
-- or a lengthened tournament whose new days have no items yet — and the end is
-- midnight after end_date, as before. That way a stale schedule can only make
-- the payout wait for midnight, never come before the tournament is over.
--
-- Still LANGUAGE sql, STABLE and not SECURITY DEFINER, so the planner can keep
-- inlining it into list_payable_tournaments.
-- =============================================
CREATE OR REPLACE FUNCTION tournament_end_instant(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT max(s.ends_at)
       FROM tournament_schedule_items s
      WHERE s.tournament_id = t.id
     HAVING max(s.ends_at) >= (t.end_date::timestamp AT TIME ZONE t.timezone)
        AND max(s.ends_at) <= ((t.end_date + 1)::timestamp AT TIME ZONE t.timezone)),
    ((t.end_date + 1)::timestamp AT TIME ZONE t.timezone)
  )
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;

REVOKE EXECUTE ON FUNCTION replace_tournament_schedule(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION replace_tournament_schedule(uuid, jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION shift_tournament_schedule() FROM PUBLIC, anon, authenticated;
