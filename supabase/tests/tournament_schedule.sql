-- =============================================================================
-- DB regression test for tournament schedules (#524):
--   * replace_tournament_schedule stores items in start order and replaces the
--     previous schedule; it refuses items outside the dates, an end before the
--     start, a blank title, too many items, and a started or cancelled
--     tournament
--   * tournament_end_instant uses the last item's end only when it falls on
--     the final day, else midnight after end_date
--   * moving the start date moves the items by the same number of days at the
--     venue's wall clock, including the reschedule bypass (#592)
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
  v_t       uuid;
  v_draft   uuid;
  v_today   uuid;
  v_start   date := current_date + 30;
  v_tz      text;
  v_count   integer;
  v_end     timestamptz;
  v_titles  text;
  v_items   jsonb;
  v_failed  boolean;
  v_msg     text;
  v_user    uuid;
  v_res     jsonb;
  v_pay     uuid;
  v_gross   integer;

BEGIN
  INSERT INTO organizations (name, entity_type) VALUES ('SCHEDULE ORG', 'individual') RETURNING id INTO v_org;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SCHEDULED', 'Venue', 'Selangor', 'Address',
    v_start, v_start + 1, date_trunc('second', now()) + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    100, 'published', 't-' || gen_random_uuid(), now(), (date_trunc('second', now()) + interval '20 days')
  ) RETURNING id, timezone INTO v_t, v_tz;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status
  ) VALUES (
    v_org, 'SCHEDULED DRAFT', 'Venue', 'Selangor', 'Address',
    v_start, v_start, date_trunc('second', now()) + interval '20 days',
    'rapid', 7, 'swiss',
    15, 10,
    '{"standard": {"amount_cents": 5000}}',
    100, 'draft'
  ) RETURNING id INTO v_draft;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status
  ) VALUES (
    v_org, 'SCHEDULED TODAY', 'Venue', 'Selangor', 'Address',
    (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date, (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date + 1,
    (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1,
    'rapid', 7, 'swiss',
    15, 10,
    '{"standard": {"amount_cents": 5000}}',
    100, 'draft'
  ) RETURNING id INTO v_today;

  -- ===== S1: stored in start order, replacing what was there ===============
  PERFORM replace_tournament_schedule(v_t, jsonb_build_array(
    jsonb_build_object('title', 'Round 2', 'starts_at', (v_start::timestamp + interval '14 hours') AT TIME ZONE v_tz, 'ends_at', (v_start::timestamp + interval '18 hours') AT TIME ZONE v_tz),
    jsonb_build_object('title', 'Old item', 'starts_at', (v_start::timestamp + interval '8 hours') AT TIME ZONE v_tz, 'ends_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz)
  ));
  v_count := replace_tournament_schedule(v_t, jsonb_build_array(
    jsonb_build_object('title', ' Round 2 ', 'starts_at', (v_start::timestamp + interval '14 hours') AT TIME ZONE v_tz, 'ends_at', (v_start::timestamp + interval '18 hours') AT TIME ZONE v_tz),
    jsonb_build_object('title', 'Round 1', 'starts_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz, 'ends_at', (v_start::timestamp + interval '13 hours') AT TIME ZONE v_tz),
    jsonb_build_object('title', 'Prize giving', 'starts_at', ((v_start + 1)::timestamp + interval '18 hours') AT TIME ZONE v_tz, 'ends_at', ((v_start + 1)::timestamp + interval '18 hours') AT TIME ZONE v_tz)
  ));
  SELECT string_agg(title, ',' ORDER BY sort_order) INTO v_titles
    FROM tournament_schedule_items WHERE tournament_id = v_t;
  IF v_count <> 3 OR v_titles IS DISTINCT FROM 'Round 1,Round 2,Prize giving' THEN
    RAISE EXCEPTION 'S1 FAIL: expected Round 1,Round 2,Prize giving, got % (%)', v_titles, v_count;
  END IF;
  RAISE NOTICE 'S1 PASS — the schedule is replaced and kept in start order, titles trimmed';

  -- ===== S2: refused writes ================================================
  FOR v_items, v_msg IN
    SELECT * FROM (VALUES
      (jsonb_build_array(jsonb_build_object('title', 'Too early',
         'starts_at', (v_start::timestamp - interval '1 hour') AT TIME ZONE v_tz,
         'ends_at', (v_start::timestamp + interval '1 hour') AT TIME ZONE v_tz)), 'SCHEDULE_INVALID: outside_dates'),
      (jsonb_build_array(jsonb_build_object('title', 'Too late',
         'starts_at', ((v_start + 1)::timestamp + interval '23 hours') AT TIME ZONE v_tz,
         'ends_at', ((v_start + 2)::timestamp + interval '1 hour') AT TIME ZONE v_tz)), 'SCHEDULE_INVALID: outside_dates'),
      (jsonb_build_array(jsonb_build_object('title', 'Backwards',
         'starts_at', (v_start::timestamp + interval '10 hours') AT TIME ZONE v_tz,
         'ends_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz)), 'SCHEDULE_INVALID: order'),
      (jsonb_build_array(jsonb_build_object('title', '   ',
         'starts_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz,
         'ends_at', (v_start::timestamp + interval '10 hours') AT TIME ZONE v_tz)), 'SCHEDULE_INVALID: title'),
      (jsonb_build_array(jsonb_build_object('title', 'Garbage', 'starts_at', 'soon', 'ends_at', 'later')), 'SCHEDULE_INVALID: times'),
      ((SELECT jsonb_agg(jsonb_build_object('title', 'Item ' || g,
         'starts_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz,
         'ends_at', (v_start::timestamp + interval '10 hours') AT TIME ZONE v_tz))
        FROM generate_series(1, 51) g), 'SCHEDULE_INVALID: too_many')
    ) AS cases(items, expected)
  LOOP
    v_failed := false;
    BEGIN
      PERFORM replace_tournament_schedule(v_t, v_items);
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

  SELECT count(*) INTO v_count FROM tournament_schedule_items WHERE tournament_id = v_t;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'S2 FAIL: a refused write changed the schedule (% items)', v_count;
  END IF;

  BEGIN
    PERFORM replace_tournament_schedule(v_today, '[]');
    RAISE EXCEPTION 'S2 FAIL: a started tournament''s schedule was written';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'SCHEDULE_LOCKED: started' THEN RAISE; END IF;
  END;

  -- Cancelled inside a block that is undone after: nothing moves a tournament
  -- back to draft (chk_commission_rate_fixed, #988).
  BEGIN
    UPDATE tournaments
      SET status = 'cancelled', slug = 't-' || gen_random_uuid(), published_at = now(),
          registration_closed_at = registration_deadline
      WHERE id = v_draft;
    BEGIN
      PERFORM replace_tournament_schedule(v_draft, '[]');
      RAISE EXCEPTION 'S2 FAIL: a cancelled tournament''s schedule was written';
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM <> 'SCHEDULE_LOCKED: cancelled' THEN RAISE; END IF;
    END;
    RAISE EXCEPTION 'S2 UNDO';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'S2 UNDO' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'S2 PASS — items outside the dates, backwards, untitled, unreadable or too many are refused, as is a started or cancelled tournament';

  -- ===== S3: the payout anchor =============================================
  v_end := tournament_end_instant(v_t);
  IF v_end <> ((v_start + 1)::timestamp + interval '18 hours') AT TIME ZONE v_tz THEN
    RAISE EXCEPTION 'S3 FAIL: end instant % should be the prize giving at 18:00 on the last day', v_end;
  END IF;

  IF tournament_end_instant(v_draft) <> (v_start + 1)::timestamp AT TIME ZONE v_tz THEN
    RAISE EXCEPTION 'S3 FAIL: with no schedule the end should be midnight after end_date';
  END IF;

  PERFORM replace_tournament_schedule(v_t, jsonb_build_array(
    jsonb_build_object('title', 'Round 1', 'starts_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz, 'ends_at', (v_start::timestamp + interval '13 hours') AT TIME ZONE v_tz)
  ));
  IF tournament_end_instant(v_t) <> (v_start + 2)::timestamp AT TIME ZONE v_tz THEN
    RAISE EXCEPTION 'S3 FAIL: a schedule that stops before the last day should leave the end at midnight';
  END IF;
  RAISE NOTICE 'S3 PASS — the end is the last item''s end only when it falls on the final day';

  -- ===== S4: items follow the start date ===================================
  PERFORM replace_tournament_schedule(v_draft, jsonb_build_array(
    jsonb_build_object('title', 'Round 1', 'starts_at', (v_start::timestamp + interval '9 hours') AT TIME ZONE v_tz, 'ends_at', (v_start::timestamp + interval '12 hours') AT TIME ZONE v_tz)
  ));
  UPDATE tournaments SET start_date = start_date + 7, end_date = end_date + 7 WHERE id = v_draft;
  SELECT count(*) INTO v_count FROM tournament_schedule_items
   WHERE tournament_id = v_draft
     AND starts_at = ((v_start + 7)::timestamp + interval '9 hours') AT TIME ZONE v_tz
     AND ends_at = ((v_start + 7)::timestamp + interval '12 hours') AT TIME ZONE v_tz;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S4 FAIL: the item did not move a week with the dates';
  END IF;

  UPDATE tournaments SET end_date = end_date + 1 WHERE id = v_draft;
  SELECT count(*) INTO v_count FROM tournament_schedule_items
   WHERE tournament_id = v_draft
     AND starts_at = ((v_start + 7)::timestamp + interval '9 hours') AT TIME ZONE v_tz;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S4 FAIL: changing only the end date moved the items';
  END IF;

  INSERT INTO users (email, first_name, last_name) VALUES ('sch-a@test.local', 'Aina', 'T') RETURNING id INTO v_user;
  v_res := create_registration_with_payment(v_user, v_t, 'standard', 10000);
  v_pay := (v_res->>'payment_id')::uuid;
  SELECT gross_amount_cents INTO v_gross FROM payments WHERE id = v_pay;
  PERFORM settle_registration_payment(v_pay, true, v_gross, 'visa');
  PERFORM set_config('app.reschedule_tournament_id', v_t::text, true);
  UPDATE tournaments SET start_date = start_date + 14, end_date = end_date + 14 WHERE id = v_t;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
  SELECT count(*) INTO v_count FROM tournament_schedule_items
   WHERE tournament_id = v_t
     AND starts_at = ((v_start + 14)::timestamp + interval '9 hours') AT TIME ZONE v_tz;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'S4 FAIL: a reschedule did not move the schedule';
  END IF;
  RAISE NOTICE 'S4 PASS — moving the start moves the items by the same days at the same wall-clock time';

  -- ===== S5: who can read and write ========================================
  PERFORM set_config('request.jwt.claims', '{}', true);
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_count FROM tournament_schedule_items WHERE tournament_id = v_t;
  IF v_count <> 1 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S5 FAIL: a published tournament''s schedule is hidden from the public (% rows)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM tournament_schedule_items WHERE tournament_id = v_draft;
  IF v_count <> 0 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S5 FAIL: a draft''s schedule is public';
  END IF;
  BEGIN
    DELETE FROM tournament_schedule_items WHERE tournament_id = v_t;
    RESET ROLE;
    RAISE EXCEPTION 'S5 FAIL: anon deleted schedule items';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'S5 PASS — the schedule is as visible as its tournament, and read-only to clients';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
