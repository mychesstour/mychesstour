-- =============================================================================
-- DB regression test for tournament schedules (#524, tournament_schedules
-- #1105), whose times are wall-clock times at the venue:
--   * replace_tournament_schedule stores items in start order and replaces the
--     previous schedule; it refuses items outside the dates, an end before the
--     start, a blank title, too many items, and a started or cancelled
--     tournament, and a user without tournament.update
--   * correcting the tournament's timezone leaves the wall-clock times alone
--     (tournament_end_instant has its own suite)
--   * moving the start date moves the items by the same number of days at the
--     venue's wall clock
--   * a published tournament closes registration at least 1 hour before its
--     first item, whichever of the two moves
--   * a published tournament's items stay inside its dates, whichever of the
--     two changes; update_tournament saves both in one step, or neither
--   * a published tournament's schedule is public; a draft's isn't, and
--     clients can't write items
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs. A failing
-- assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org     uuid;
  v_owner   uuid;
  v_t       uuid;
  v_draft   uuid;
  v_today   uuid;
  v_start   date := current_date + 30;
  v_tz      text;
  v_count   integer;
  v_titles  text;
  v_items   jsonb;
  v_failed  boolean;
  v_msg     text;

BEGIN
  v_org := test.organization('SCHEDULE ORG');
  v_owner := test.account('schedule-owner@test.local', 'O', 'T');
  PERFORM test.grant(v_owner, 'owner', v_org);
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SCHEDULED', 'Venue', 'Selangor', 'Address',
    v_start, v_start + 1, date_trunc('second', now()) + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), now(), (date_trunc('second', now()) + interval '20 days')
  ) RETURNING id, timezone INTO v_t, v_tz;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status
  ) VALUES (
    v_org, 'SCHEDULED DRAFT', 'Venue', 'Selangor', 'Address',
    v_start, v_start, date_trunc('second', now()) + interval '20 days',
    'rapid', 7, 'swiss',
    15, 10,
    100, 'draft'
  ) RETURNING id INTO v_draft;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status
  ) VALUES (
    v_org, 'SCHEDULED TODAY', 'Venue', 'Selangor', 'Address',
    (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date, (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date + 1,
    (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1,
    'rapid', 7, 'swiss',
    15, 10,
    100, 'draft'
  ) RETURNING id INTO v_today;

  -- ===== S1: stored in start order, replacing what was there ===============
  PERFORM replace_tournament_schedule(v_t, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Round 2', 'starts_at', v_start::timestamp + interval '14 hours', 'ends_at', (v_start::timestamp + interval '18 hours')),
    jsonb_build_object('title', 'Old item', 'starts_at', (v_start::timestamp + interval '8 hours'), 'ends_at', (v_start::timestamp + interval '9 hours'))
  ));
  v_count := replace_tournament_schedule(v_t, v_owner, jsonb_build_array(
    jsonb_build_object('title', ' Round 2 ', 'starts_at', v_start::timestamp + interval '14 hours', 'ends_at', (v_start::timestamp + interval '18 hours')),
    jsonb_build_object('title', 'Round 1', 'starts_at', (v_start::timestamp + interval '9 hours'), 'ends_at', (v_start::timestamp + interval '13 hours')),
    jsonb_build_object('title', 'Prize giving', 'starts_at', ((v_start + 1)::timestamp + interval '18 hours'), 'ends_at', ((v_start + 1)::timestamp + interval '18 hours'))
  ));
  SELECT string_agg(title, ',' ORDER BY sort_order) INTO v_titles
    FROM tournament_schedules WHERE tournament_id = v_t;
  IF v_count <> 3 OR v_titles IS DISTINCT FROM 'Round 1,Round 2,Prize giving' THEN
    RAISE EXCEPTION 'S1 FAIL: expected Round 1,Round 2,Prize giving, got % (%)', v_titles, v_count;
  END IF;
  RAISE NOTICE 'S1 PASS — the schedule is replaced and kept in start order, titles trimmed';

  -- ===== S2: refused writes ================================================
  FOR v_items, v_msg IN
    SELECT * FROM (VALUES
      (jsonb_build_array(jsonb_build_object('title', 'Too early',
         'starts_at', (v_start::timestamp - interval '1 hour'),
         'ends_at', (v_start::timestamp + interval '1 hour'))), 'SCHEDULE_INVALID: outside_dates'),
      (jsonb_build_array(jsonb_build_object('title', 'Too late',
         'starts_at', ((v_start + 1)::timestamp + interval '23 hours'),
         'ends_at', ((v_start + 2)::timestamp + interval '1 hour'))), 'SCHEDULE_INVALID: outside_dates'),
      (jsonb_build_array(jsonb_build_object('title', 'Backwards',
         'starts_at', (v_start::timestamp + interval '10 hours'),
         'ends_at', (v_start::timestamp + interval '9 hours'))), 'SCHEDULE_INVALID: order'),
      (jsonb_build_array(
         jsonb_build_object('title', 'Round 2',
           'starts_at', (v_start::timestamp + interval '11 hours'),
           'ends_at', (v_start::timestamp + interval '13 hours')),
         jsonb_build_object('title', 'Round 1',
           'starts_at', (v_start::timestamp + interval '10 hours'),
           'ends_at', (v_start::timestamp + interval '12 hours'))), 'SCHEDULE_INVALID: overlap'),
      (jsonb_build_array(
         jsonb_build_object('title', 'All rounds',
           'starts_at', (v_start::timestamp + interval '9 hours'),
           'ends_at', (v_start::timestamp + interval '17 hours')),
         jsonb_build_object('title', 'Lunch',
           'starts_at', (v_start::timestamp + interval '12 hours'),
           'ends_at', (v_start::timestamp + interval '13 hours')),
         jsonb_build_object('title', 'Talk',
           'starts_at', (v_start::timestamp + interval '18 hours'),
           'ends_at', (v_start::timestamp + interval '19 hours'))), 'SCHEDULE_INVALID: overlap'),
      (jsonb_build_array(jsonb_build_object('title', '   ',
         'starts_at', (v_start::timestamp + interval '9 hours'),
         'ends_at', (v_start::timestamp + interval '10 hours'))), 'SCHEDULE_INVALID: title'),
      (jsonb_build_array(jsonb_build_object('title', 'Garbage', 'starts_at', 'soon', 'ends_at', 'later')), 'SCHEDULE_INVALID: times'),
      ((SELECT jsonb_agg(jsonb_build_object('title', 'Item ' || g,
         'starts_at', (v_start::timestamp + interval '9 hours'),
         'ends_at', (v_start::timestamp + interval '10 hours')))
        FROM generate_series(1, 51) g), 'SCHEDULE_INVALID: too_many')
    ) AS cases(items, expected)
  LOOP
    v_failed := false;
    BEGIN
      PERFORM replace_tournament_schedule(v_t, v_owner, v_items);
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM <> v_msg THEN
        RAISE EXCEPTION 'S2 FAIL: expected %, got %', v_msg, SQLERRM;
      END IF;
      v_failed := true;
    END;
    IF NOT v_failed THEN
      RAISE EXCEPTION 'S2 FAIL: % was accepted', v_msg;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_count FROM tournament_schedules WHERE tournament_id = v_t;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'S2 FAIL: a refused write changed the schedule (% items)', v_count;
  END IF;

  BEGIN
    PERFORM replace_tournament_schedule(v_t, test.account('schedule-other@test.local', 'X', 'T'), '[]');
    RAISE EXCEPTION 'S2 FAIL: a user outside the organization wrote the schedule';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'FORBIDDEN%' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM replace_tournament_schedule(v_today, v_owner, '[]');
    RAISE EXCEPTION 'S2 FAIL: a started tournament''s schedule was written';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'SCHEDULE_LOCKED: started' THEN RAISE; END IF;
  END;

  -- Cancelled inside a block that is undone after: nothing moves a tournament
  -- back to draft (trg_tournament_details_commission_fixed).
  BEGIN
    UPDATE tournaments
      SET status = 'cancelled', slug = 't-' || gen_random_uuid(), published_at = now(),
          registration_closed_at = registration_deadline
      WHERE id = v_draft;
    BEGIN
      PERFORM replace_tournament_schedule(v_draft, v_owner, '[]');
      RAISE EXCEPTION 'S2 FAIL: a cancelled tournament''s schedule was written';
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM <> 'SCHEDULE_LOCKED: cancelled' THEN RAISE; END IF;
    END;
    RAISE EXCEPTION 'S2 UNDO';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'S2 UNDO' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'S2 PASS — items outside the dates, backwards, untitled, unreadable or too many are refused, as is a started or cancelled tournament';

  -- ===== S3: a timezone correction keeps the wall clock ===================
  UPDATE tournaments SET timezone = 'Asia/Bangkok' WHERE id = v_t;
  SELECT count(*) INTO v_count FROM tournament_schedules
   WHERE tournament_id = v_t AND starts_at = v_start::timestamp + interval '9 hours';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S3 FAIL: correcting the timezone moved Round 1 off 09:00';
  END IF;
  UPDATE tournaments SET timezone = v_tz WHERE id = v_t;
  RAISE NOTICE 'S3 PASS — a timezone correction leaves the items at their wall-clock times';

  -- ===== S4: items follow the start date ===================================
  PERFORM replace_tournament_schedule(v_draft, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Round 1', 'starts_at', (v_start::timestamp + interval '9 hours'), 'ends_at', (v_start::timestamp + interval '12 hours'))
  ));
  UPDATE tournaments SET start_date = start_date + 7, end_date = end_date + 7 WHERE id = v_draft;
  SELECT count(*) INTO v_count FROM tournament_schedules
   WHERE tournament_id = v_draft
     AND starts_at = (v_start + 7)::timestamp + interval '9 hours'
     AND ends_at = (v_start + 7)::timestamp + interval '12 hours';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S4 FAIL: the item did not move a week with the dates';
  END IF;

  UPDATE tournaments SET end_date = end_date + 1 WHERE id = v_draft;
  SELECT count(*) INTO v_count FROM tournament_schedules
   WHERE tournament_id = v_draft
     AND starts_at = (v_start + 7)::timestamp + interval '9 hours';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S4 FAIL: changing only the end date moved the items';
  END IF;

  UPDATE tournaments SET start_date = start_date + 14, end_date = end_date + 14 WHERE id = v_t;
  SELECT count(*) INTO v_count FROM tournament_schedules
   WHERE tournament_id = v_t
     AND starts_at = (v_start + 14)::timestamp + interval '9 hours';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S4 FAIL: a published tournament''s schedule did not move with its dates';
  END IF;
  RAISE NOTICE 'S4 PASS — moving the start moves the items by the same days at the same wall-clock time';

  -- ===== S6: registration closes an hour before the first item ============
  -- Round 1 is at 09:00 on the first day; the check waits for the commit.
  UPDATE tournaments
    SET registration_deadline = ((v_start + 14)::timestamp + interval '8 hours') AT TIME ZONE v_tz
    WHERE id = v_t;
  SET CONSTRAINTS trg_tournaments_deadline_before_schedule IMMEDIATE;
  SET CONSTRAINTS trg_tournaments_deadline_before_schedule DEFERRED;
  FOR v_msg IN
    SELECT * FROM (VALUES
      (format('UPDATE tournaments SET registration_deadline = registration_deadline + interval ''1 minute'' WHERE id = %L', v_t)),
      (format('UPDATE tournament_schedules SET starts_at = starts_at - interval ''1 minute'' WHERE tournament_id = %L AND sort_order = 0', v_t)),
      (format('UPDATE tournaments SET timezone = ''Asia/Tokyo'' WHERE id = %L', v_t))
    ) AS late(stmt)
  LOOP
    BEGIN
      EXECUTE v_msg;
      SET CONSTRAINTS trg_tournaments_deadline_before_schedule IMMEDIATE;
      RAISE EXCEPTION 'S6 FAIL: accepted: %', v_msg;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM NOT LIKE 'REGISTRATION_DEADLINE_LATE:%' THEN RAISE; END IF;
      SET CONSTRAINTS trg_tournaments_deadline_before_schedule DEFERRED;
    END;
  END LOOP;

  UPDATE tournaments
    SET registration_deadline = ((v_start + 7)::timestamp + interval '10 hours') AT TIME ZONE timezone
    WHERE id = v_draft;
  SET CONSTRAINTS trg_tournaments_deadline_before_schedule IMMEDIATE;
  BEGIN
    UPDATE tournaments
      SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
          registration_closed_at = registration_deadline
      WHERE id = v_draft;
    RAISE EXCEPTION 'S6 FAIL: a draft closing after its first item was published';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'REGISTRATION_DEADLINE_LATE:%' THEN RAISE; END IF;
  END;
  SET CONSTRAINTS trg_tournaments_deadline_before_schedule DEFERRED;
  RAISE NOTICE 'S6 PASS — a published tournament closes registration at least 1 hour before its first item; a draft is checked when published';

  -- ===== S5: who can read and write ========================================
  PERFORM set_config('request.jwt.claims', '{}', true);
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_count FROM tournament_schedules WHERE tournament_id = v_t;
  IF v_count <> 3 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S5 FAIL: a published tournament''s schedule is hidden from the public (% rows)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM tournament_schedules WHERE tournament_id = v_draft;
  IF v_count <> 0 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S5 FAIL: a draft''s schedule is public';
  END IF;
  BEGIN
    DELETE FROM tournament_schedules WHERE tournament_id = v_t;
    RESET ROLE;
    RAISE EXCEPTION 'S5 FAIL: anon deleted schedule items';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'S5 PASS — the schedule is as visible as its tournament, and read-only to clients';

  -- ===== S7: a published tournament's items stay inside its dates ==========
  -- v_t now runs from v_start + 14 to v_start + 15, its last item on the last day.
  BEGIN
    UPDATE tournaments SET end_date = start_date WHERE id = v_t;
    SET CONSTRAINTS trg_tournament_schedules_dates IMMEDIATE;
    RAISE EXCEPTION 'S7 FAIL: a published tournament was shortened past its last item';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'SCHEDULE_OUTSIDE_DATES:%' THEN RAISE; END IF;
    SET CONSTRAINTS trg_tournament_schedules_dates DEFERRED;
  END;
  BEGIN
    UPDATE tournament_schedules SET ends_at = ends_at + interval '1 day'
     WHERE tournament_id = v_t AND title = 'Prize giving';
    SET CONSTRAINTS trg_tournament_schedules_dates IMMEDIATE;
    RAISE EXCEPTION 'S7 FAIL: a published tournament''s item was moved past the last day';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'SCHEDULE_OUTSIDE_DATES:%' THEN RAISE; END IF;
    SET CONSTRAINTS trg_tournament_schedules_dates DEFERRED;
  END;

  UPDATE tournaments SET end_date = start_date + 1 WHERE id = v_draft;
  PERFORM replace_tournament_schedule(v_draft, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Day 2', 'starts_at', (v_start + 8)::timestamp + interval '9 hours', 'ends_at', (v_start + 8)::timestamp + interval '12 hours')
  ));
  BEGIN
    UPDATE tournaments SET end_date = start_date WHERE id = v_draft;
    SET CONSTRAINTS trg_tournament_schedules_dates IMMEDIATE;
    SET CONSTRAINTS trg_tournament_schedules_dates DEFERRED;
    UPDATE tournaments
      SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
          registration_closed_at = registration_deadline
      WHERE id = v_draft;
    SET CONSTRAINTS trg_tournament_schedules_dates IMMEDIATE;
    RAISE EXCEPTION 'S7 FAIL: a draft with an item outside its dates was published';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'SCHEDULE_OUTSIDE_DATES:%' THEN RAISE; END IF;
    SET CONSTRAINTS trg_tournament_schedules_dates DEFERRED;
  END;
  RAISE NOTICE 'S7 PASS — a published tournament''s items stay inside its dates; a draft is checked when published';

  -- ===== S8: details and schedule saved in one step, or not at all =========
  PERFORM update_tournament(v_t, v_owner, jsonb_build_object('end_date', v_start + 14), p_schedule => jsonb_build_array(
    jsonb_build_object('title', 'Only round', 'starts_at', (v_start + 14)::timestamp + interval '9 hours', 'ends_at', (v_start + 14)::timestamp + interval '12 hours')
  ));
  SET CONSTRAINTS trg_tournament_schedules_dates IMMEDIATE;
  SET CONSTRAINTS trg_tournament_schedules_dates DEFERRED;
  SELECT count(*) INTO v_count FROM tournament_schedules s JOIN tournaments t ON t.id = s.tournament_id
   WHERE t.id = v_t AND t.end_date = v_start + 14 AND s.title = 'Only round';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S8 FAIL: the shorter dates and the new schedule were not saved together';
  END IF;
  BEGIN
    PERFORM update_tournament(v_t, v_owner, '{"name": "HALF SAVED"}', p_schedule => jsonb_build_array(
      jsonb_build_object('title', 'Late', 'starts_at', (v_start + 20)::timestamp, 'ends_at', (v_start + 20)::timestamp)
    ));
    RAISE EXCEPTION 'S8 FAIL: an item outside the dates was accepted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'SCHEDULE_INVALID: outside_dates' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM tournaments WHERE id = v_t AND name = 'HALF SAVED') THEN
    RAISE EXCEPTION 'S8 FAIL: the name was saved without the schedule';
  END IF;
  RAISE NOTICE 'S8 PASS — update_tournament saves the details and the schedule together, or neither';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
