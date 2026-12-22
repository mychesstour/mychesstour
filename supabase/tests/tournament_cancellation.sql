-- =============================================================================
-- DB regression test for tournament_cancellation_requests (#1108):
--   C1  a tournament has at most one request that isn't rejected: a second
--       while one is pending, or after one was approved, is refused; after a
--       rejection the organizer may ask again
--   C2  the CHECKs: a blank reason; a pending request with a review note or
--       a review time; a rejection without a note; a review before the
--       request; a reviewer without a review time
--   C3  requested_at defaults to now and the id is an identity
--   A1  each request is audited under the organization
--   S1  RLS: org staff with tournament.read see their requests, an outsider
--       sees none, and clients write nothing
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

DO $$
DECLARE
  v_org        uuid := test.organization('TC ORG');
  v_owner      uuid;
  v_admin_user uuid := test.account('tc-admin@test.local');
  v_member_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_t          uuid;
  v_t2         uuid;
  v_req        integer;
  v_req2       integer;
  v_row        tournament_cancellation_requests;
BEGIN
  v_owner := test.account('tc-owner@test.local');
  PERFORM test.account('tc-member@test.local', 'M', 'T', v_member_auth);
  PERFORM test.account('tc-outsider@test.local', 'X', 'T', v_outsider_auth);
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
         'published', 'tc-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  FROM unnest(ARRAY['TC ONE', 'TC TWO']) n;
  SELECT id INTO v_t FROM tournaments WHERE name = 'TC ONE';
  SELECT id INTO v_t2 FROM tournaments WHERE name = 'TC TWO';

  -- ===== C1 / C3: one request that isn't rejected ==========================
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue flooded') RETURNING * INTO v_row;
  v_req := v_row.id;
  IF v_row.status <> 'pending' OR v_row.requested_at <> now() THEN
    RAISE EXCEPTION 'C3 FAIL: a new request should be pending, requested now';
  END IF;
  RAISE NOTICE 'C3 PASS — a request starts pending, requested now, with an identity id';

  PERFORM pg_temp.expect_error('C1 second while pending',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason) VALUES (%L, %L, 'Again')$q$, v_t, v_owner)),
    '23505%uq_tournament_cancellation_requests_not_rejected%');

  UPDATE tournament_cancellation_requests
  SET status = 'rejected', reviewed_by = v_admin_user, reviewed_at = now(), review_note = 'Move it instead'
  WHERE id = v_req;
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Still flooded') RETURNING id INTO v_req2;
  IF v_req2 <= v_req THEN
    RAISE EXCEPTION 'C3 FAIL: ids should come from the identity, in order';
  END IF;

  UPDATE tournament_cancellation_requests
  SET status = 'approved', reviewed_by = v_admin_user, reviewed_at = now()
  WHERE id = v_req2;
  PERFORM pg_temp.expect_error('C1 after approval',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason) VALUES (%L, %L, 'Once more')$q$, v_t, v_owner)),
    '23505%uq_tournament_cancellation_requests_not_rejected%');
  RAISE NOTICE 'C1 PASS — no second request while one is pending or once one is approved; a rejection allows another';

  -- ===== C2: the CHECKs ====================================================
  PERFORM pg_temp.expect_error('C2 blank reason',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason) VALUES (%L, '  ')$q$, v_t2)),
    '23514%chk_tournament_cancellation_requests_reason%');
  PERFORM pg_temp.expect_error('C2 pending with a note',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason, review_note) VALUES (%L, 'R', 'Note')$q$, v_t2)),
    '23514%chk_tournament_cancellation_requests_review_note%');
  PERFORM pg_temp.expect_error('C2 pending with a review time',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason, reviewed_at) VALUES (%L, 'R', now())$q$, v_t2)),
    '23514%chk_tournament_cancellation_requests_review_shape%');
  PERFORM pg_temp.expect_error('C2 reviewed without a time',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason, status) VALUES (%L, 'R', 'approved')$q$, v_t2)),
    '23514%chk_tournament_cancellation_requests_review_shape%');
  PERFORM pg_temp.expect_error('C2 rejected without a note',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason, status, reviewed_at) VALUES (%L, 'R', 'rejected', now())$q$, v_t2)),
    '23514%chk_tournament_cancellation_requests_review_note%');
  PERFORM pg_temp.expect_error('C2 reviewed before requested',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason, status, reviewed_at) VALUES (%L, 'R', 'approved', now() - interval '1 hour')$q$, v_t2)),
    '23514%chk_tournament_cancellation_requests_reviewed_at%');
  PERFORM pg_temp.expect_error('C2 reviewer without a time',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason, reviewed_by) VALUES (%L, 'R', %L)$q$, v_t2, v_admin_user)),
    '23514%chk_tournament_cancellation_requests_reviewed_by%');
  RAISE NOTICE 'C2 PASS — the reason, review-shape and reviewer CHECKs refuse what they rule out';

  -- ===== A1: the audit trail ===============================================
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'tournament_cancellation_requests' AND record_id = v_req::text
      AND action = 'INSERT' AND organization_id = v_org
  ) OR NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'tournament_cancellation_requests' AND record_id = v_req2::text
      AND action = 'UPDATE' AND new_data ->> 'status' = 'approved' AND organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'A1 FAIL: requests and their reviews should be audited under the organization';
  END IF;
  RAISE NOTICE 'A1 PASS — requests and reviews are audited under the organization';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_cancellation_requests WHERE tournament_id = v_t) <> 2 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: org staff should see both of their tournament''s requests';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM tournament_cancellation_requests) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider should see no cancellation requests';
  END IF;
  PERFORM pg_temp.expect_error('S1 client insert',
    pg_temp.error_of(format($q$INSERT INTO tournament_cancellation_requests (tournament_id, reason) VALUES (%L, 'R')$q$, v_t2)),
    '42501%');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — org staff read their requests, outsiders read none, clients write nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
