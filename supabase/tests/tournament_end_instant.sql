-- =============================================================================
-- DB regression test for tournament_end_instant (#1105): the instant a
-- tournament is finished, the anchor for its automatic payout.
--
-- Covers:
--   T1  with no schedule, midnight at the venue closing end_date
--   T2  the last item's end, read at the venue, when it falls on end_date
--       (midnight closing end_date included)
--   T3  a schedule that stops before end_date, or a stale item past it,
--       leaves the end at midnight
--   T4  the tournament's timezone turns the wall clock into the instant
--       (a venue in Thailand ends an hour after the same wall clock in
--       Malaysia)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it
-- persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org   uuid := test.organization('END INSTANT ORG');
  v_owner uuid := test.account('end-instant@test.local', 'O', 'T');
  v_t     uuid;
  v_start date := current_date + 30;
  v_end   date := current_date + 31;
BEGIN
  PERFORM test.grant(v_owner, 'owner', v_org);
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants
  ) VALUES (
    v_org, 'END INSTANT', 'Venue', 'Selangor', 'Shah Alam',
    v_start, v_end, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100
  ) RETURNING id INTO v_t;

  -- ===== T1 ================================================================
  IF tournament_end_instant(v_t) <> (v_end + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur' THEN
    RAISE EXCEPTION 'T1 FAIL: with no schedule the end should be midnight closing end_date, got %',
      tournament_end_instant(v_t);
  END IF;
  RAISE NOTICE 'T1 PASS — with no schedule, the end is midnight at the venue closing end_date';

  -- ===== T2 ================================================================
  PERFORM replace_tournament_schedule(v_t, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Round 1', 'starts_at', v_start::timestamp + interval '9 hours', 'ends_at', v_start::timestamp + interval '13 hours'),
    jsonb_build_object('title', 'Prize giving', 'starts_at', v_end::timestamp + interval '18 hours', 'ends_at', v_end::timestamp + interval '19 hours')
  ));
  IF tournament_end_instant(v_t) <> (v_end::timestamp + interval '19 hours') AT TIME ZONE 'Asia/Kuala_Lumpur' THEN
    RAISE EXCEPTION 'T2 FAIL: the end should be the prize giving''s end, got %', tournament_end_instant(v_t);
  END IF;

  PERFORM replace_tournament_schedule(v_t, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Blitz night', 'starts_at', v_end::timestamp + interval '20 hours', 'ends_at', (v_end + 1)::timestamp)
  ));
  IF tournament_end_instant(v_t) <> (v_end + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur' THEN
    RAISE EXCEPTION 'T2 FAIL: an item ending at midnight should end the tournament at midnight';
  END IF;
  RAISE NOTICE 'T2 PASS — the last item''s end on end_date is the end';

  -- ===== T3 ================================================================
  PERFORM replace_tournament_schedule(v_t, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Round 1', 'starts_at', v_start::timestamp + interval '9 hours', 'ends_at', v_start::timestamp + interval '13 hours')
  ));
  IF tournament_end_instant(v_t) <> (v_end + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur' THEN
    RAISE EXCEPTION 'T3 FAIL: a schedule stopping before end_date should leave the end at midnight';
  END IF;

  UPDATE tournaments SET end_date = v_start WHERE id = v_t;
  INSERT INTO tournament_schedules (tournament_id, sort_order, title, starts_at, ends_at)
  VALUES (v_t, 2, 'Stale', (v_start + 1)::timestamp + interval '9 hours', (v_start + 1)::timestamp + interval '10 hours');
  IF tournament_end_instant(v_t) <> (v_start + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur' THEN
    RAISE EXCEPTION 'T3 FAIL: an item past end_date should not move the end, got %', tournament_end_instant(v_t);
  END IF;
  DELETE FROM tournament_schedules WHERE tournament_id = v_t AND sort_order = 2;
  UPDATE tournaments SET end_date = v_end WHERE id = v_t;
  RAISE NOTICE 'T3 PASS — a schedule that stops early, or runs past end_date, leaves the end at midnight';

  -- ===== T4 ================================================================
  PERFORM replace_tournament_schedule(v_t, v_owner, jsonb_build_array(
    jsonb_build_object('title', 'Prize giving', 'starts_at', v_end::timestamp + interval '18 hours', 'ends_at', v_end::timestamp + interval '19 hours')
  ));
  UPDATE tournaments SET timezone = 'Asia/Bangkok' WHERE id = v_t;
  IF tournament_end_instant(v_t) <> (v_end::timestamp + interval '19 hours') AT TIME ZONE 'Asia/Bangkok'
     OR tournament_end_instant(v_t) - (v_end::timestamp + interval '19 hours') AT TIME ZONE 'Asia/Kuala_Lumpur' <> interval '1 hour' THEN
    RAISE EXCEPTION 'T4 FAIL: 19:00 in Bangkok should be an hour after 19:00 in Kuala Lumpur, got %', tournament_end_instant(v_t);
  END IF;
  RAISE NOTICE 'T4 PASS — the venue''s timezone turns the wall clock into the instant';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
