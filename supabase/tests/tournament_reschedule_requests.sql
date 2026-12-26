-- =============================================================================
-- DB regression test for tournament_reschedule_requests (#1109):
--   Q1  a tournament has at most one request that isn't rejected: a second
--       while one is pending is refused, and so is any request once one was
--       approved (a tournament is rescheduled at most once); after a
--       rejection the organizer may ask again
--   Q2  the CHECKs: a blank reason; dates out of order; a request that moves
--       nothing; a choice deadline on anything but an approved request; a
--       pending request with a review note or a review time; a rejection
--       without a note; a review before the request; a reviewer without a
--       review time
--   Q3  requested_at defaults to now and the id is an identity
--   A1  requests and reviews are audited under the organization
--   S1  RLS: org staff with tournament.read see their requests, an outsider
--       sees none, and clients write nothing
-- review_tournament_reschedule and the players' choices are covered by
-- tournament_reschedule.sql.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.expect_error(p_label text, p_err text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(p_err, 'no error');
  END IF;
END $$;

-- An insert into the table with the given extra columns, for the CHECK cases.
CREATE FUNCTION pg_temp.insert_sql(p_t uuid, p_columns text, p_values text) RETURNS text
LANGUAGE sql AS $$
  SELECT format(
    'INSERT INTO tournament_reschedule_requests (tournament_id, old_start_date, old_end_date, new_start_date, new_end_date, reason%s) '
    'VALUES (%L, current_date + 30, current_date + 31, current_date + 44, current_date + 45, ''R''%s)',
    p_columns, p_t, p_values);
$$;

DO $$
DECLARE
  v_org        uuid := test.organization('TR ORG');
  v_owner      uuid;
  v_admin_user uuid := test.account('tr-admin@test.local');
  v_member_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_t          uuid;
  v_t2         uuid;
  v_req        integer;
  v_req2       integer;
  v_row        tournament_reschedule_requests;
BEGIN
  v_owner := test.account('tr-owner@test.local');
  PERFORM test.account('tr-member@test.local', 'M', 'T', v_member_auth);
  PERFORM test.account('tr-outsider@test.local', 'X', 'T', v_outsider_auth);
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_member_auth, id FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  )
  SELECT v_org, n, 'Venue', 'Selangor', 'Shah Alam',
         current_date + 30, current_date + 31, now() + interval '20 days',
         'classical', 9, 'swiss', 90, 30, 100,
         'published', 'tr-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  FROM unnest(ARRAY['TR ONE', 'TR TWO']) n;
  SELECT id INTO v_t FROM tournaments WHERE name = 'TR ONE';
  SELECT id INTO v_t2 FROM tournaments WHERE name = 'TR TWO';

  -- ===== Q1 / Q3: one request that isn't rejected ==========================
  EXECUTE pg_temp.insert_sql(v_t, ', requested_by', format(', %L', v_owner)) || ' RETURNING *' INTO v_row;
  v_req := v_row.id;
  IF v_row.status <> 'pending' OR v_row.requested_at <> now() OR v_row.requested_by <> v_owner THEN
    RAISE EXCEPTION 'Q3 FAIL: a new request should be pending, requested now, by its organizer';
  END IF;
  RAISE NOTICE 'Q3 PASS — a request starts pending, requested now, with an identity id';

  PERFORM pg_temp.expect_error('Q1 second while pending',
    pg_temp.error_of(pg_temp.insert_sql(v_t, '', '')), '23505%uq_tournament_reschedule_requests_not_rejected%');

  UPDATE tournament_reschedule_requests
  SET status = 'rejected', reviewed_by = v_admin_user, reviewed_at = now(), review_note = 'Pick a closer date'
  WHERE id = v_req;
  EXECUTE pg_temp.insert_sql(v_t, '', '') || ' RETURNING id' INTO v_req2;
  IF v_req2 <= v_req THEN
    RAISE EXCEPTION 'Q3 FAIL: ids should come from the identity, in order';
  END IF;

  UPDATE tournament_reschedule_requests
  SET status = 'approved', reviewed_by = v_admin_user, reviewed_at = now(), choice_deadline = now() + interval '7 days'
  WHERE id = v_req2;
  PERFORM pg_temp.expect_error('Q1 after approval',
    pg_temp.error_of(pg_temp.insert_sql(v_t, '', '')), '23505%uq_tournament_reschedule_requests_not_rejected%');
  RAISE NOTICE 'Q1 PASS — no second request while one is pending; rescheduled at most once; a rejection allows another';

  -- ===== Q2: the CHECKs ====================================================
  PERFORM pg_temp.expect_error('Q2 blank reason',
    pg_temp.error_of(replace(pg_temp.insert_sql(v_t2, '', ''), '''R''', '''  ''')),
    '23514%chk_tournament_reschedule_requests_reason%');
  PERFORM pg_temp.expect_error('Q2 new dates out of order',
    pg_temp.error_of(replace(pg_temp.insert_sql(v_t2, '', ''), 'current_date + 45', 'current_date + 43')),
    '23514%chk_tournament_reschedule_requests_new_dates_order%');
  PERFORM pg_temp.expect_error('Q2 old dates out of order',
    pg_temp.error_of(replace(pg_temp.insert_sql(v_t2, '', ''), 'current_date + 31', 'current_date + 29')),
    '23514%chk_tournament_reschedule_requests_old_dates_order%');
  PERFORM pg_temp.expect_error('Q2 moves nothing',
    pg_temp.error_of(replace(replace(pg_temp.insert_sql(v_t2, '', ''), 'current_date + 44', 'current_date + 30'), 'current_date + 45', 'current_date + 31')),
    '23514%chk_tournament_reschedule_requests_moves%');
  PERFORM pg_temp.expect_error('Q2 choice deadline while pending',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', choice_deadline', ', now()')),
    '23514%chk_tournament_reschedule_requests_choice_deadline%');
  PERFORM pg_temp.expect_error('Q2 approved without a choice deadline',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', status, reviewed_at', ', ''approved'', now()')),
    '23514%chk_tournament_reschedule_requests_choice_deadline%');
  PERFORM pg_temp.expect_error('Q2 pending with a note',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', review_note', ', ''Note''')),
    '23514%chk_tournament_reschedule_requests_review_note%');
  PERFORM pg_temp.expect_error('Q2 pending with a review time',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', reviewed_at', ', now()')),
    '23514%chk_tournament_reschedule_requests_review_shape%');
  PERFORM pg_temp.expect_error('Q2 rejected without a note',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', status, reviewed_at', ', ''rejected'', now()')),
    '23514%chk_tournament_reschedule_requests_review_note%');
  PERFORM pg_temp.expect_error('Q2 reviewed before requested',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', status, reviewed_at, review_note', ', ''rejected'', now() - interval ''1 hour'', ''N''')),
    '23514%chk_tournament_reschedule_requests_reviewed_at%');
  PERFORM pg_temp.expect_error('Q2 reviewer without a time',
    pg_temp.error_of(pg_temp.insert_sql(v_t2, ', reviewed_by', format(', %L', v_admin_user))),
    '23514%chk_tournament_reschedule_requests_reviewed_by%');
  RAISE NOTICE 'Q2 PASS — the reason, dates, choice-deadline, review-shape and reviewer CHECKs refuse what they rule out';

  -- ===== A1: the audit trail ===============================================
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'tournament_reschedule_requests' AND record_id = v_req::text
      AND action = 'INSERT' AND organization_id = v_org
  ) OR NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'tournament_reschedule_requests' AND record_id = v_req2::text
      AND action = 'UPDATE' AND new_data ->> 'status' = 'approved' AND organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'A1 FAIL: requests and their reviews should be audited under the organization';
  END IF;
  RAISE NOTICE 'A1 PASS — requests and reviews are audited under the organization';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_reschedule_requests WHERE tournament_id = v_t) <> 2 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: org staff should see both of their tournament''s requests';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM tournament_reschedule_requests) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider should see no reschedule requests';
  END IF;
  PERFORM pg_temp.expect_error('S1 client insert', pg_temp.error_of(pg_temp.insert_sql(v_t2, '', '')), '42501%');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — org staff read their requests, outsiders read none, clients write nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
