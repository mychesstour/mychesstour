-- =============================================================================
-- Regression test: profile_claim_requests, a new account asking to take over
-- an orphaned dependent profile, reviewed by an admin (#1038, #1091).
--
-- Covers:
--   P1  one pending request per player; another account's request for a
--       different player is fine, and a reviewed request frees the player
--   P2  the review CHECKs: a rejection needs a note, a pending request has no
--       note and no review time, a reviewer needs a review time, the review
--       comes after the request
--   P3  reads: the requester sees their own requests, another account sees
--       none, an admin holding platform.profile_claim.read sees them all;
--       nobody writes through the table
--   P4  the rows go with the player and with the requesting account; the
--       reviewer's account going only clears reviewed_by
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_asker_auth  uuid := gen_random_uuid();
  v_other_auth  uuid := gen_random_uuid();
  v_asker       uuid;
  v_other       uuid;
  v_admin       uuid;
  v_orphan      uuid;
  v_orphan2     uuid;
  v_req         uuid;
  v_req2        uuid;
  v_count       integer;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  v_asker := test.account('claim.asker@gmail.com', 'Ada', 'Asker', v_asker_auth);
  v_other := test.account('claim.other@test.local', 'Otto', 'Other', v_other_auth);
  v_admin := test.admin();
  v_orphan := test.dependent('Ada', 'Asker', DATE '1990-01-01');
  v_orphan2 := test.dependent('Ola', 'Orphan', DATE '1992-01-01');

  -- ===== P1 ===============================================================
  INSERT INTO profile_claim_requests (player_id, user_id)
  VALUES (v_orphan, v_asker) RETURNING id INTO v_req;
  BEGIN
    INSERT INTO profile_claim_requests (player_id, user_id) VALUES (v_orphan, v_other);
    RAISE EXCEPTION 'P1 FAIL: a second pending request for the same player';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_profile_claim_requests_one_pending%' THEN RAISE; END IF;
  END;
  INSERT INTO profile_claim_requests (player_id, user_id)
  VALUES (v_orphan2, v_other) RETURNING id INTO v_req2;
  RAISE NOTICE 'P1 PASS: one pending request per player';

  -- ===== P2 ===============================================================
  BEGIN
    UPDATE profile_claim_requests SET status = 'rejected', reviewed_at = now(), reviewed_by = v_admin
     WHERE id = v_req;
    RAISE EXCEPTION 'P2 FAIL: a rejection without a note';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_profile_claim_requests_review_note%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE profile_claim_requests SET review_note = 'early' WHERE id = v_req;
    RAISE EXCEPTION 'P2 FAIL: a pending request with a note';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_profile_claim_requests_review_note%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE profile_claim_requests SET status = 'approved' WHERE id = v_req;
    RAISE EXCEPTION 'P2 FAIL: approved with no review time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_profile_claim_requests_reviewed_at%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE profile_claim_requests SET reviewed_at = now() WHERE id = v_req;
    RAISE EXCEPTION 'P2 FAIL: a pending request with a review time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_profile_claim_requests_reviewed_at%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE profile_claim_requests SET reviewed_by = v_admin WHERE id = v_req;
    RAISE EXCEPTION 'P2 FAIL: a reviewer with no review time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_profile_claim_requests_reviewed_by%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE profile_claim_requests
       SET status = 'approved', reviewed_by = v_admin, reviewed_at = created_at - interval '1 minute'
     WHERE id = v_req;
    RAISE EXCEPTION 'P2 FAIL: reviewed before it was asked';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_profile_claim_requests_reviewed_after_created%' THEN RAISE; END IF;
  END;

  UPDATE profile_claim_requests
     SET status = 'rejected', reviewed_by = v_admin, reviewed_at = now(), review_note = 'The names don''t match.'
   WHERE id = v_req;
  INSERT INTO profile_claim_requests (player_id, user_id) VALUES (v_orphan, v_asker);
  RAISE NOTICE 'P2 PASS: the review CHECKs hold, and a reviewed request frees the player';

  -- ===== P3 ===============================================================
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_asker_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM profile_claim_requests;
  RESET ROLE;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'P3 FAIL: the requester sees % of their 2 requests', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_other_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM profile_claim_requests WHERE user_id = v_asker;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'P3 FAIL: another account sees % of the requester''s requests', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM profile_claim_requests;
  RESET ROLE;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'P3 FAIL: the admin sees % of 3 requests', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_asker_auth, 'role', 'authenticated')::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO profile_claim_requests (player_id, user_id) VALUES (v_orphan2, v_asker);
    RAISE EXCEPTION 'P3 FAIL: a client inserted a request';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE authenticated;
    UPDATE profile_claim_requests SET status = 'approved', reviewed_at = now() WHERE user_id = v_asker;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RESET ROLE;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'P3 FAIL: a client approved % of their own requests', v_count;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'P3 PASS: the requester and admins read, nobody writes';

  -- ===== P4 ===============================================================
  DELETE FROM auth.users WHERE id = v_admin;
  IF EXISTS (SELECT 1 FROM profile_claim_requests WHERE id = v_req AND reviewed_by IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM profile_claim_requests WHERE id = v_req) THEN
    RAISE EXCEPTION 'P4 FAIL: the reviewer''s account going should only clear reviewed_by';
  END IF;
  DELETE FROM players WHERE id = v_orphan2;
  IF EXISTS (SELECT 1 FROM profile_claim_requests WHERE id = v_req2) THEN
    RAISE EXCEPTION 'P4 FAIL: a request outlived its player';
  END IF;
  DELETE FROM auth.users WHERE id = v_asker_auth;
  IF EXISTS (SELECT 1 FROM profile_claim_requests WHERE user_id = v_asker) THEN
    RAISE EXCEPTION 'P4 FAIL: a request outlived the requesting account';
  END IF;
  RAISE NOTICE 'P4 PASS: requests go with the player and the requester';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
