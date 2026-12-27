-- =============================================================================
-- Regression test: cancellation and new-dates requests nobody reviewed (#1186).
--
--   U1  a request still pending on the start date, in the tournament's own time
--       zone, is rejected once with the standard note and no reviewer; the dates
--       and the tournament stay, and it no longer holds the payout
--   U2  one whose tournament hasn't started, or was cancelled, is left alone
--   U3  clients can't call the function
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

DO $$
DECLARE
  -- Always a later date than at UTC-12.
  v_today    date := (now() AT TIME ZONE 'Pacific/Kiritimati')::date;
  v_org      uuid := test.organization('REQUESTS ORG');
  v_admin    uuid := test.admin();
  v_cancel   uuid;
  v_move     uuid;
  v_t        uuid;
  v_req      integer;
  v_req2     integer;
  v_early    integer;
  v_text     text;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== U1 / U2 ==============================================================
  v_cancel := pg_temp.tournament(v_org, 'UR CANCEL', v_today, 'Pacific/Kiritimati');
  v_move   := pg_temp.tournament(v_org, 'UR MOVE', v_today, 'Pacific/Kiritimati');
  v_req    := pg_temp.ask_to_cancel(v_cancel);
  v_req2   := pg_temp.ask_to_move(v_move);
  v_early  := pg_temp.ask_to_cancel(pg_temp.tournament(v_org, 'UR TOMORROW', v_today, 'Etc/GMT+12'));
  v_t      := pg_temp.tournament(v_org, 'UR CANCELLED', v_today, 'Pacific/Kiritimati');
  PERFORM pg_temp.ask_to_move(v_t);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;

  IF tournament_payout_block_reason(v_cancel) <> 'cancellation_pending'
     OR tournament_payout_block_reason(v_move) <> 'reschedule_pending' THEN
    RAISE EXCEPTION 'U1 FAIL: a pending request should hold the payout';
  END IF;

  SELECT string_agg(kind || ':' || request_id || ':' || tournament_id, ' ' ORDER BY kind) INTO v_text
  FROM close_started_tournament_requests();
  IF v_text IS DISTINCT FROM format('cancellation:%s:%s reschedule:%s:%s', v_req, v_cancel, v_req2, v_move) THEN
    RAISE EXCEPTION 'U1 FAIL: closed %', v_text;
  END IF;
  IF (SELECT count(*) FROM (
        SELECT status, reviewed_by, reviewed_at, review_note FROM tournament_cancellation_requests WHERE id = v_req
        UNION ALL
        SELECT status, reviewed_by, reviewed_at, review_note FROM tournament_reschedule_requests WHERE id = v_req2
      ) r
      WHERE status = 'rejected' AND reviewed_by IS NULL AND reviewed_at = now()
        AND review_note = 'The tournament started before this request was reviewed.') <> 2 THEN
    RAISE EXCEPTION 'U1 FAIL: both should be rejected with the note and no reviewer';
  END IF;
  IF EXISTS (SELECT 1 FROM tournaments WHERE id IN (v_cancel, v_move) AND (status <> 'published' OR start_date <> v_today))
     OR tournament_payout_block_reason(v_cancel) IS NOT NULL
     OR tournament_payout_block_reason(v_move) IS NOT NULL THEN
    RAISE EXCEPTION 'U1 FAIL: the tournaments should go ahead, with nothing holding the payout';
  END IF;
  IF EXISTS (SELECT 1 FROM close_started_tournament_requests()) THEN
    RAISE EXCEPTION 'U1 FAIL: a second run closed something again';
  END IF;
  RAISE NOTICE 'U1 PASS — closed once from the start date, and the payout is no longer held';

  IF (SELECT status FROM tournament_cancellation_requests WHERE id = v_early) <> 'pending'
     OR (SELECT status FROM tournament_reschedule_requests WHERE tournament_id = v_t) <> 'pending' THEN
    RAISE EXCEPTION 'U2 FAIL: closed a request it shouldn''t';
  END IF;
  RAISE NOTICE 'U2 PASS — nothing is closed before the start, or on a cancelled tournament';

  -- ===== U3: clients ==========================================================
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM close_started_tournament_requests();
    RESET ROLE; RAISE EXCEPTION 'U3 FAIL: a client closed requests';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'U3 PASS — clients can''t call it';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
