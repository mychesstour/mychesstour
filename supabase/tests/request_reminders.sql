-- =============================================================================
-- Regression test: tournament_request_reminders (#1186).
--
--   M1  a pending cancellation or new-dates request is due 'three_days' from 3
--       days before the start (a missed day is made up), and 'one_day' on the
--       day before, by the date at the venue; nothing at 4 days or on the day
--   M2  each reminder is returned once
--   M3  nothing for a request that was reviewed, or whose tournament was
--       cancelled, and no reminder on or after the day the request was filed
--   M4  a new request after a rejection gets its own reminder
--   M5  a row names exactly one request; clients can't read the table or call
--       the function
--
-- HOW TO RUN: as the other suites. Runs inside a transaction that ROLLBACKs. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED".
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_start date, p_timezone text DEFAULT 'Asia/Kuala_Lumpur')
RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, timezone,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam', p_timezone,
    p_start, p_start + 1, now() - interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'tr-' || gen_random_uuid(), now() - interval '30 days', now() - interval '20 days'
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.ask_to_cancel(p_t uuid, p_at timestamptz DEFAULT now() - interval '10 days') RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_cancellation_requests (tournament_id, reason, requested_at)
  VALUES (p_t, 'Venue lost', p_at) RETURNING id;
$$;

CREATE FUNCTION pg_temp.ask_to_move(p_t uuid, p_at timestamptz DEFAULT now() - interval '10 days') RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_reschedule_requests
    (tournament_id, old_start_date, old_end_date, new_start_date, new_end_date, reason, requested_at)
  SELECT id, start_date, end_date, start_date + 30, end_date + 30, 'Venue busy', p_at
  FROM tournaments WHERE id = p_t
  RETURNING id;
$$;

-- The reminders due now, as '<tournament> <kind> <stage>'.
CREATE FUNCTION pg_temp.due() RETURNS text[]
LANGUAGE sql AS $$
  SELECT coalesce(array_agg(t.name || ' ' || d.kind || ' ' || d.stage ORDER BY t.name), '{}')
  FROM claim_tournament_request_reminders() d
  LEFT JOIN tournament_cancellation_requests c ON d.kind = 'cancellation' AND c.id = d.request_id
  LEFT JOIN tournament_reschedule_requests q ON d.kind = 'reschedule' AND q.id = d.request_id
  JOIN tournaments t ON t.id = coalesce(c.tournament_id, q.tournament_id);
$$;

DO $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_org   uuid := test.organization('REMINDERS ORG');
  v_admin uuid := test.admin();
  v_t     uuid;
  v_req   integer;
  v_due   text[];
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== M1 / M2 ==============================================================
  PERFORM pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'C' || d, v_today + d)),
          pg_temp.ask_to_move(pg_temp.tournament(v_org, 'D' || d, v_today + d))
  FROM generate_series(0, 4) d;
  -- The same instant is 2 days before the start at UTC-12 at the earliest when
  -- it is the day before it on Kiritimati.
  PERFORM pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'EAST', (now() AT TIME ZONE 'Pacific/Kiritimati')::date + 1, 'Pacific/Kiritimati')),
          pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'WEST', (now() AT TIME ZONE 'Pacific/Kiritimati')::date + 1, 'Etc/GMT+12'));

  v_due := pg_temp.due();
  IF v_due IS DISTINCT FROM ARRAY[
    'C1 cancellation one_day', 'C2 cancellation three_days', 'C3 cancellation three_days',
    'D1 reschedule one_day', 'D2 reschedule three_days', 'D3 reschedule three_days',
    'EAST cancellation one_day', 'WEST cancellation three_days'
  ] THEN
    RAISE EXCEPTION 'M1 FAIL: due %', v_due;
  END IF;
  RAISE NOTICE 'M1 PASS — due 3 days and 1 day before the start, at the venue';

  v_due := pg_temp.due();
  IF v_due <> '{}' THEN RAISE EXCEPTION 'M2 FAIL: due again %', v_due; END IF;
  RAISE NOTICE 'M2 PASS — each goes out once';

  -- ===== M3 ==================================================================
  v_req := pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'REVIEWED', v_today + 3));
  PERFORM review_tournament_cancellation(v_req, v_admin, 'reject', 'Move it instead');
  v_t := pg_temp.tournament(v_org, 'CANCELLED', v_today + 3);
  PERFORM pg_temp.ask_to_move(v_t);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  PERFORM pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'FILED TODAY', v_today + 3), now());
  PERFORM pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'FILED TODAY LATE', v_today + 1), now());
  v_due := pg_temp.due();
  IF v_due <> '{}' THEN RAISE EXCEPTION 'M3 FAIL: due %', v_due; END IF;
  RAISE NOTICE 'M3 PASS — nothing after a review, on a cancelled tournament or just after filing';

  -- ===== M4 ==================================================================
  SELECT id INTO v_t FROM tournaments WHERE name = 'C1';
  UPDATE tournament_cancellation_requests
  SET status = 'rejected', reviewed_at = now(), review_note = 'No' WHERE tournament_id = v_t;
  PERFORM pg_temp.ask_to_cancel(v_t);
  v_due := pg_temp.due();
  IF v_due IS DISTINCT FROM ARRAY['C1 cancellation one_day'] THEN
    RAISE EXCEPTION 'M4 FAIL: due %', v_due;
  END IF;
  RAISE NOTICE 'M4 PASS — a new request gets its own reminder';

  -- ===== M5 ==================================================================
  BEGIN
    INSERT INTO tournament_request_reminders (stage) VALUES ('one_day');
    RAISE EXCEPTION 'M5 FAIL: a reminder without a request was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  SET LOCAL ROLE authenticated;
  BEGIN
    IF EXISTS (SELECT 1 FROM tournament_request_reminders) THEN
      RESET ROLE; RAISE EXCEPTION 'M5 FAIL: a client read the reminders';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM claim_tournament_request_reminders();
    RESET ROLE; RAISE EXCEPTION 'M5 FAIL: a client claimed the reminders';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'M5 PASS — one request per row, and clients see nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
