-- =============================================================================
-- 513 — Refuse schedule items that overlap (#1225)
--
-- Each item was checked on its own, so Round 1 could end after Round 2 starts.
-- replace_tournament_schedule (333) now also refuses, with
-- SCHEDULE_INVALID: overlap, an item that starts before an earlier one ends.
-- "Earlier" means any item that starts first, not only the one just before, so
-- a long item can't contain a short one. Back-to-back items are allowed.
--
-- Schedules already saved are left alone; they are checked when next saved.
-- The rest of the function is unchanged.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION replace_tournament_schedule(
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
