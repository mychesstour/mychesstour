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
--   A6  accept_account_handover moves the player's record onto the new login:
--       signup's own player row goes, the login is verified, the contact
--       address is cleared, the guardianship is claimed, the handover is
--       accepted and the Terms are recorded
--   A7  repeating it for the same login changes nothing and returns the
--       player; another login is refused
--   A8  it refuses an unknown, expired or revoked handover, another mailbox, a
--       guardian who no longer acts for the player, an under-18 and blank
--       Terms
--   A9  atomic: a failure in its last write leaves nothing changed
--   A10 only the service role can run accept_account_handover and
--       start_account_handover
--   A11 start_account_handover starts one for 72 hours; the same mailbox
--       renews the row (new token, later expiry, sent_at kept), another
--       mailbox revokes it and starts a new one
--   A12 it refuses someone who isn't the guardian, a player with an account,
--       an under-18, a malformed or registered address, and a mailbox with a
--       pending handover for someone else, and leaves the pending link as it
--       was
--
-- Cancelling a handover and making the login run in the routes through the
-- service role (src/services/guardianship/account-claims.ts); the vitest
-- suite there covers them.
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
END;
$$;

-- The state a handover changes, as one value to compare before and after.
CREATE FUNCTION pg_temp.handover_state(p_player uuid, p_login uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'player_login', (SELECT user_id FROM players WHERE id = p_player),
    'login_player', (SELECT id FROM players WHERE user_id = p_login),
    'contact',      (SELECT contact_email FROM player_details WHERE player_id = p_player),
    'verified',     (SELECT verified_at IS NOT NULL FROM users WHERE id = p_login),
    'guardianship', (SELECT jsonb_agg(status) FROM guardianships WHERE dependent_player_id = p_player),
    'handover',     (SELECT jsonb_agg(status ORDER BY id) FROM account_handover WHERE dependent_player_id = p_player),
    'terms',        (SELECT count(*) FROM terms_acceptances WHERE on_behalf = p_player AND accepted_by = p_login)
  );
$$;

-- Runs an accept that must be refused with p_like and change nothing.
CREATE FUNCTION pg_temp.expect_refused(
  p_label text, p_like text, p_token text, p_player uuid, p_login uuid, p_terms text DEFAULT '2026-12-15'
) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_before jsonb := pg_temp.handover_state(p_player, p_login);
  v_error  text;
BEGIN
  BEGIN
    PERFORM accept_account_handover(p_token, p_login, p_terms);
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLERRM;
  END;
  IF v_error IS NULL OR v_error NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(v_error, 'no error');
  END IF;
  IF pg_temp.handover_state(p_player, p_login) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '% FAIL: a refused accept changed % to %', p_label, v_before,
      pg_temp.handover_state(p_player, p_login);
  END IF;
END;
$$;

DO $$
DECLARE
  c_token    CONSTANT text := repeat('1', 64);
  v_guardian uuid;
  v_ada      uuid;
  v_login    uuid;
  v_other    uuid;
  v_id       integer;
  v_state    jsonb;
BEGIN
  v_guardian := test.account('accept.guardian@test.local', 'Gwen', 'Guardian');
  v_ada := test.dependent('Ada', 'Adult', DATE '1990-01-01');
  UPDATE player_details SET contact_email = 'ada.contact@test.local' WHERE player_id = v_ada;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method)
  VALUES (v_guardian, v_ada, 'carer', 'authorised', 'guardian_attestation');
  INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, sent_at, expires_at)
  VALUES (v_ada, v_guardian, 'ada.login@test.local', c_token, now() - interval '1 hour', now() + interval '71 hours')
  RETURNING id INTO v_id;
  v_login := test.account('ada.login@test.local', 'Ada', 'Adult');
  v_other := test.account('ada.other@test.local', 'Ada', 'Other');

  -- ===== A8 ===============================================================
  PERFORM pg_temp.expect_refused('A8 unknown link', 'CLAIM_INVALID%', repeat('2', 64), v_ada, v_login);
  PERFORM pg_temp.expect_refused('A8 another mailbox', 'CLAIM_EMAIL_MISMATCH%', c_token, v_ada, v_other);
  PERFORM pg_temp.expect_refused('A8 blank Terms', 'TERMS_REQUIRED%', c_token, v_ada, v_login, ' ');

  UPDATE account_handover SET expires_at = now() WHERE id = v_id;
  PERFORM pg_temp.expect_refused('A8 expired', 'CLAIM_INVALID%expired%', c_token, v_ada, v_login);
  UPDATE account_handover SET expires_at = now() + interval '71 hours', status = 'revoked', revoked_at = now() WHERE id = v_id;
  PERFORM pg_temp.expect_refused('A8 revoked', 'CLAIM_INVALID%revoked%', c_token, v_ada, v_login);
  UPDATE account_handover SET status = 'pending', revoked_at = NULL WHERE id = v_id;

  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE dependent_player_id = v_ada;
  PERFORM pg_temp.expect_refused('A8 guardian gone', 'CLAIM_INVALID%guardian%', c_token, v_ada, v_login);
  UPDATE guardianships SET status = 'active', revoked_at = NULL WHERE dependent_player_id = v_ada;

  UPDATE player_details SET date_of_birth = (current_date - interval '18 years' + interval '1 day')::date WHERE player_id = v_ada;
  PERFORM pg_temp.expect_refused('A8 under 18', 'UNDER_18%', c_token, v_ada, v_login);
  UPDATE player_details SET date_of_birth = DATE '1990-01-01' WHERE player_id = v_ada;
  RAISE NOTICE 'A8 PASS: every refusal holds and changes nothing';

  -- ===== A9 ===============================================================
  -- The Terms row is the last write; a version that isn't a date fails its CHECK.
  PERFORM pg_temp.expect_refused('A9', '%chk_terms_acceptances_version_iso%', c_token, v_ada, v_login, 'not-a-date');
  RAISE NOTICE 'A9 PASS: a failure in the last write undoes all of it';

  -- ===== A6 ===============================================================
  IF accept_account_handover(c_token, v_login, '2026-12-15') <> v_ada THEN
    RAISE EXCEPTION 'A6 FAIL: it should return the player';
  END IF;
  v_state := pg_temp.handover_state(v_ada, v_login);
  IF v_state IS DISTINCT FROM jsonb_build_object(
    'player_login', v_login, 'login_player', v_ada, 'contact', NULL, 'verified', true,
    'guardianship', jsonb_build_array('claimed'), 'handover', jsonb_build_array('accepted'), 'terms', 1
  ) THEN
    RAISE EXCEPTION 'A6 FAIL: the handover left %', v_state;
  END IF;
  IF (SELECT count(*) FROM players WHERE user_id = v_login) <> 1
     OR (SELECT auth_user_id FROM account_handover WHERE id = v_id) <> v_login
     OR (SELECT responded_at FROM account_handover WHERE id = v_id) IS NULL THEN
    RAISE EXCEPTION 'A6 FAIL: the login or the handover row is wrong';
  END IF;
  RAISE NOTICE 'A6 PASS: the record moves onto the login';

  -- ===== A7 ===============================================================
  IF accept_account_handover(c_token, v_login, '2026-12-15') <> v_ada
     OR pg_temp.handover_state(v_ada, v_login) IS DISTINCT FROM v_state THEN
    RAISE EXCEPTION 'A7 FAIL: a repeat for the same login should change nothing';
  END IF;
  PERFORM pg_temp.expect_refused('A7 another login', 'CLAIM_INVALID%accepted%', c_token, v_ada, v_other);
  RAISE NOTICE 'A7 PASS: a repeat is a no-op, another login is refused';

  -- ===== A10 ==============================================================
  IF has_function_privilege('anon', 'accept_account_handover(text, uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'accept_account_handover(text, uuid, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'accept_account_handover(text, uuid, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'start_account_handover(uuid, uuid, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'start_account_handover(uuid, uuid, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'start_account_handover(uuid, uuid, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'A10 FAIL: only the service role should run them';
  END IF;
  RAISE NOTICE 'A10 PASS: server-only';
END;
$$;

-- Runs a start that must be refused with p_like and leave every handover as
-- it was.
CREATE FUNCTION pg_temp.expect_not_started(
  p_label text, p_like text, p_guardian uuid, p_player uuid, p_email text
) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_before jsonb := (SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM account_handover h);
  v_error  text;
BEGIN
  BEGIN
    PERFORM start_account_handover(p_guardian, p_player, p_email, repeat('0', 64));
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLERRM;
  END;
  IF v_error IS NULL OR v_error NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(v_error, 'no error');
  END IF;
  IF (SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM account_handover h) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '% FAIL: a refused start changed the pending handover', p_label;
  END IF;
END;
$$;

DO $$
DECLARE
  v_guardian uuid := test.account('start.guardian@test.local', 'Gwen', 'Guardian');
  v_stranger uuid := test.account('start.stranger@test.local', 'Sam', 'Stranger');
  v_bea      uuid := test.dependent('Bea', 'Adult', DATE '1990-01-01');
  v_cal      uuid := test.dependent('Cal', 'Adult', DATE '1991-01-01');
  v_kid      uuid := test.dependent('Kit', 'Kid', (current_date - interval '10 years')::date);
  v_first    account_handover;
  v_row      account_handover;
  v_res      jsonb;
BEGIN
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method) VALUES
    (v_guardian, v_bea, 'carer', 'authorised', 'guardian_attestation'),
    (v_guardian, v_cal, 'carer', 'authorised', 'guardian_attestation'),
    (v_guardian, v_kid, 'parent', 'minor', NULL);

  -- ===== A11 ==============================================================
  v_res := start_account_handover(v_guardian, v_bea, ' Bea.Adult@Gmail.com ', repeat('3', 64));
  SELECT * INTO v_first FROM account_handover WHERE dependent_player_id = v_bea;
  IF v_res->>'target_email' <> 'bea.adult@gmail.com' OR (v_res->>'id')::integer <> v_first.id
     OR v_first.status <> 'pending' OR v_first.guardian_user_id <> v_guardian
     OR v_first.target_email <> 'bea.adult@gmail.com' OR v_first.token_hash <> repeat('3', 64)
     OR v_first.expires_at <> now() + interval '72 hours' THEN
    RAISE EXCEPTION 'A11 FAIL: started % / %', v_res, row_to_json(v_first);
  END IF;

  UPDATE account_handover SET sent_at = now() - interval '4 days', expires_at = now() - interval '1 day'
   WHERE id = v_first.id;
  PERFORM start_account_handover(v_guardian, v_bea, 'beaadult+again@gmail.com', repeat('4', 64));
  SELECT * INTO v_row FROM account_handover WHERE dependent_player_id = v_bea;
  IF v_row.id <> v_first.id OR v_row.token_hash <> repeat('4', 64) OR v_row.status <> 'pending'
     OR v_row.target_email <> 'beaadult+again@gmail.com' OR v_row.sent_at <> now() - interval '4 days'
     OR v_row.expires_at <> now() + interval '72 hours' THEN
    RAISE EXCEPTION 'A11 FAIL: the same mailbox should renew the handover, got %', row_to_json(v_row);
  END IF;

  PERFORM start_account_handover(v_guardian, v_bea, 'bea@test.local', repeat('5', 64));
  IF (SELECT status FROM account_handover WHERE id = v_first.id) <> 'revoked'
     OR (SELECT target_email FROM account_handover WHERE dependent_player_id = v_bea AND status = 'pending') <> 'bea@test.local' THEN
    RAISE EXCEPTION 'A11 FAIL: another mailbox should revoke the first handover and start one';
  END IF;
  RAISE NOTICE 'A11 PASS: a handover starts, renews and moves to another mailbox';

  -- ===== A12 ==============================================================
  PERFORM start_account_handover(v_guardian, v_cal, 'cal@test.local', repeat('6', 64));
  PERFORM pg_temp.expect_not_started('A12 mailbox pending elsewhere', '%uq_account_handover_pending_target_email%', v_guardian, v_bea, 'cal@test.local');
  PERFORM pg_temp.expect_not_started('A12 registered address', 'EMAIL_TAKEN%', v_guardian, v_bea, 'start.stranger+x@test.local');
  PERFORM pg_temp.expect_not_started('A12 malformed address', 'INVALID_EMAIL%', v_guardian, v_bea, 'not-an-email');
  PERFORM pg_temp.expect_not_started('A12 not the guardian', 'DEPENDENT_NOT_FOUND%', v_stranger, v_bea, 'bea2@test.local');
  PERFORM pg_temp.expect_not_started('A12 under 18', 'UNDER_18%', v_guardian, v_kid, 'kit@test.local');
  UPDATE player_details SET contact_email = NULL WHERE player_id = v_cal;
  DELETE FROM players WHERE user_id = v_stranger;
  UPDATE players SET user_id = v_stranger WHERE id = v_cal;
  PERFORM pg_temp.expect_not_started('A12 has an account', 'CLAIM_NOT_ALLOWED%', v_guardian, v_cal, 'cal2@test.local');
  RAISE NOTICE 'A12 PASS: every refusal leaves the pending link working';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
