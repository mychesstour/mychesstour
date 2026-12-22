-- =============================================================================
-- Regression test: account_handover, a guardian handing a dependent's record
-- over to the player (#720, #1090).
--
-- Covers:
--   A1  one pending handover per dependent, and one per mailbox (any variant
--       of the address) across dependents
--   A2  the CHECKs: a lower-case address, expiry after sending, accepted means
--       an auth user and a response time, declined means a response time,
--       revoked means a revoke time
--   A3  revoking the pending handover frees both slots
--   A4  the rows go with the dependent's player and with the guardian's
--       account (ON DELETE CASCADE)
--   A5  server-only: a signed-in guardian reads none of their handovers and
--       can't write one
--
-- A5 runs before A4, which deletes the guardian's account.
--
-- The handover itself (start, cancel, accept) runs in the routes through the
-- service role (src/services/guardianship/account-claims.ts); its steps are
-- covered by the vitest suite there.
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_guardian_auth uuid := gen_random_uuid();
  v_guardian      uuid;
  v_ada           uuid;
  v_ben           uuid;
  v_id            integer;
  v_count         integer;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  v_guardian := test.account('handover.guardian@gmail.com', 'Gwen', 'Guardian', v_guardian_auth);
  v_ada := test.dependent('Ada', 'Adult', DATE '1990-01-01');
  v_ben := test.dependent('Ben', 'Adult', DATE '1991-01-01');

  -- ===== A1 ===============================================================
  INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
  VALUES (v_ada, v_guardian, 'ada.adult@gmail.com', repeat('a', 64), now() + interval '72 hours')
  RETURNING id INTO v_id;

  BEGIN
    INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
    VALUES (v_ada, v_guardian, 'ada.other@test.local', repeat('b', 64), now() + interval '72 hours');
    RAISE EXCEPTION 'A1 FAIL: a second pending handover for the same dependent';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_account_handover_one_pending%' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
    VALUES (v_ben, v_guardian, 'adaadult+ben@gmail.com', repeat('c', 64), now() + interval '72 hours');
    RAISE EXCEPTION 'A1 FAIL: two pending handovers to the same mailbox';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_account_handover_pending_target_email%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'A1 PASS: one pending handover per dependent and per mailbox';

  -- ===== A2 ===============================================================
  BEGIN
    INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
    VALUES (v_ben, v_guardian, 'Ben@test.local', repeat('d', 64), now() + interval '72 hours');
    RAISE EXCEPTION 'A2 FAIL: an address with capitals';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_email_lower%' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, sent_at, expires_at)
    VALUES (v_ben, v_guardian, 'ben@test.local', repeat('d', 64), now(), now());
    RAISE EXCEPTION 'A2 FAIL: a handover that expires as it is sent';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_expires_after_sent%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE account_handover SET status = 'accepted', responded_at = now() WHERE id = v_id;
    RAISE EXCEPTION 'A2 FAIL: accepted with no auth user';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_accepted%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE account_handover SET status = 'accepted', auth_user_id = gen_random_uuid() WHERE id = v_id;
    RAISE EXCEPTION 'A2 FAIL: accepted with no response time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_responded%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE account_handover SET status = 'declined' WHERE id = v_id;
    RAISE EXCEPTION 'A2 FAIL: declined with no response time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_responded%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE account_handover SET status = 'revoked' WHERE id = v_id;
    RAISE EXCEPTION 'A2 FAIL: revoked with no revoke time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_revoked%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE account_handover SET revoked_at = now() WHERE id = v_id;
    RAISE EXCEPTION 'A2 FAIL: a pending handover with a revoke time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_account_handover_revoked%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'A2 PASS: the CHECKs hold';

  -- ===== A3 ===============================================================
  UPDATE account_handover SET status = 'revoked', revoked_at = now() WHERE id = v_id;
  INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
  VALUES (v_ada, v_guardian, 'ada.adult@gmail.com', repeat('e', 64), now() + interval '72 hours');
  INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
  VALUES (v_ben, v_guardian, 'ben@test.local', repeat('f', 64), now() + interval '72 hours');
  RAISE NOTICE 'A3 PASS: a revoked handover frees the dependent and the mailbox';

  -- ===== A5 ===============================================================
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_guardian_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM account_handover;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'A5 FAIL: the guardian reads % handovers through the table', v_count;
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, expires_at)
    VALUES (v_ben, v_guardian, 'ben2@test.local', repeat('9', 64), now() + interval '72 hours');
    RAISE EXCEPTION 'A5 FAIL: a client inserted a handover';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'A5 PASS: the table is server-only';

  -- ===== A4 ===============================================================
  DELETE FROM players WHERE id = v_ada;
  IF EXISTS (SELECT 1 FROM account_handover WHERE dependent_player_id = v_ada) THEN
    RAISE EXCEPTION 'A4 FAIL: a handover outlived its dependent';
  END IF;
  DELETE FROM auth.users WHERE id = v_guardian_auth;
  IF EXISTS (SELECT 1 FROM account_handover WHERE guardian_user_id = v_guardian) THEN
    RAISE EXCEPTION 'A4 FAIL: a handover outlived its guardian''s account';
  END IF;
  RAISE NOTICE 'A4 PASS: handovers go with either side';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
