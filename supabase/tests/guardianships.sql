-- =============================================================================
-- Regression test: the guardianship schema (#706).
--
-- Covers:
--   G1  an account always has an email; a player always has a name; only a
--       player with no account has a contact email, stored lower-cased
--   G3  guardianship constraints: no self-guardianship, one row per pair,
--       known relationship / basis / status / method values, a minor's
--       guardian is a parent or legal guardian with no authorisation method,
--       an adult's always has one, revoked <=> revoked_at, and a dependent
--       has at most one active guardianship (uq_guardianships_one_active)
--   G4  an active guardian can't set deleted_at (GUARDIAN_HAS_DEPENDENTS);
--       setting a dependent's deleted_at revokes their guardianships; deleting
--       either side removes the rows (ON DELETE CASCADE)
--   G5  a guardian holds at most 10 active guardianships: the 11th insert and
--       reactivating a revoked one at the cap are refused; revoked and claimed
--       rows don't count
--   G6  inserts and updates are written to audit_logs
--   G7  RLS: the guardian and a dependent with a login can read the row,
--       anyone else can't, and a client can't write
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
  v_adult_auth    uuid := gen_random_uuid();
  v_stranger_auth uuid := gen_random_uuid();
  v_guardian      uuid;
  v_adult         uuid;
  v_stranger      uuid;
  v_child         uuid;
  v_kids          uuid[] := ARRAY[]::uuid[];
  v_kid           uuid;
  v_g_child       uuid;
  v_g_adult       uuid;
  v_g_tenth       uuid;
  v_g4_guardian   uuid;
  v_g4_helper     uuid;
  v_g4_adult      uuid;
  v_g4_kid        uuid;
  v_g4            uuid;
  v_type          text;
  v_count         integer;
  v_ok            boolean;
  i               integer;
BEGIN
  -- ---- fixtures -----------------------------------------------------------
  v_guardian := test.account('guard-guardian@test.local', 'Gina', 'Guardian', v_guardian_auth);
  v_adult := test.account('guard-adult@test.local', 'Ada', 'Adult', v_adult_auth);
  v_stranger := test.account('guard-stranger@test.local', 'Stan', 'Stranger', v_stranger_auth);

  -- ===== G1 ===============================================================
  v_child := test.dependent('Kai', 'Child');

  BEGIN
    UPDATE users SET email = NULL WHERE id = v_adult;
    RAISE EXCEPTION 'G1 FAIL: an account''s email was cleared';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;

  BEGIN
    UPDATE players SET first_name = '  ' WHERE id = v_child;
    RAISE EXCEPTION 'G1 FAIL: a player was given a blank name';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE player_details SET contact_email = 'ada@test.local' WHERE player_id = test.pid(v_adult);
    RAISE EXCEPTION 'G1 FAIL: a player with an account was given a contact email';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE player_details SET contact_email = 'Kai@Test.Local' WHERE player_id = v_child;
    RAISE EXCEPTION 'G1 FAIL: a contact email was stored with capitals';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE player_details SET contact_email = 'kai@test.local' WHERE player_id = v_child;
  RAISE NOTICE 'G1 PASS — account email, player name and contact email rules hold';

  -- ===== G3 ===============================================================
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_guardian, test.pid(v_child), 'parent', 'minor')
    RETURNING id INTO v_g_child;

  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                             authorisation_method)
    VALUES (v_guardian, test.pid(v_adult), 'carer', 'authorised', 'player_invite')
    RETURNING id INTO v_g_adult;

  BEGIN
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                               authorisation_method)
      VALUES (v_adult, test.pid(v_adult), 'other', 'authorised', 'player_invite');
    RAISE EXCEPTION 'G3 FAIL: someone became their own guardian';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
      VALUES (v_guardian, test.pid(v_child), 'legal_guardian', 'minor');
    RAISE EXCEPTION 'G3 FAIL: a second row for the same pair was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  FOR i IN 1..7 LOOP
    v_ok := false;
    BEGIN
      CASE i
        WHEN 1 THEN  -- unknown relationship
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                                     authorisation_method)
            VALUES (v_stranger, test.pid(v_adult), 'sibling', 'authorised', 'player_invite');
        WHEN 2 THEN  -- unknown basis
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                                     authorisation_method)
            VALUES (v_stranger, test.pid(v_adult), 'carer', 'inferred', 'player_invite');
        WHEN 3 THEN  -- unknown status
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                                     authorisation_method, status)
            VALUES (v_stranger, test.pid(v_adult), 'carer', 'authorised', 'player_invite', 'paused');
        WHEN 4 THEN  -- unknown authorisation method
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                                     authorisation_method)
            VALUES (v_stranger, test.pid(v_adult), 'carer', 'authorised', 'email');
        WHEN 5 THEN  -- a minor's guardian with an authorisation method
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                                     authorisation_method)
            VALUES (v_stranger, test.pid(v_child), 'parent', 'minor', 'guardian_attestation');
        WHEN 6 THEN  -- an adult's helper with no authorisation method
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
            VALUES (v_stranger, test.pid(v_adult), 'carer', 'authorised');
        WHEN 7 THEN  -- a coach accepting the Terms for a child
          INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
            VALUES (v_stranger, test.pid(v_child), 'coach', 'minor');
      END CASE;
    EXCEPTION WHEN check_violation OR invalid_text_representation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'G3 FAIL: invalid guardianship case % was accepted', i;
    END IF;
  END LOOP;

  BEGIN
    UPDATE guardianships SET status = 'revoked' WHERE id = v_g_adult;
    RAISE EXCEPTION 'G3 FAIL: revoked without a revoked_at';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE guardianships SET revoked_at = now() WHERE id = v_g_adult;
    RAISE EXCEPTION 'G3 FAIL: an active row carries a revoked_at';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
      VALUES (v_stranger, test.pid(v_child), 'parent', 'minor');
    RAISE EXCEPTION 'G3 FAIL: a dependent got a second active guardianship';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'G3 PASS — guardianship constraints hold';

  -- ===== G4 ===============================================================
  v_g4_guardian := test.account('g4-guardian@test.local', 'G4', 'Guardian');
  v_g4_helper := test.account('g4-helper@test.local', 'G4', 'Helper');
  v_g4_adult := test.account('g4-adult@test.local', 'G4', 'Adult');
  v_g4_kid := test.dependent('G4', 'Kid');
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_g4_guardian, v_g4_kid, 'parent', 'minor');
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                             authorisation_method)
    VALUES (v_g4_helper, test.pid(v_g4_adult), 'carer', 'authorised', 'player_invite')
    RETURNING id INTO v_g4;

  BEGIN
    UPDATE users SET deleted_at = now() WHERE id = v_g4_guardian;
    RAISE EXCEPTION 'G4 FAIL: an active guardian''s account was marked deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GUARDIAN_HAS_DEPENDENTS%' THEN RAISE; END IF;
  END;

  UPDATE users SET deleted_at = now() WHERE id = v_g4_adult;
  IF (SELECT status FROM guardianships WHERE id = v_g4) <> 'revoked' THEN
    RAISE EXCEPTION 'G4 FAIL: deleting the helped adult''s account left the guardianship active';
  END IF;

  DELETE FROM players WHERE id = v_g4_kid;
  DELETE FROM users WHERE id = v_g4_helper;
  IF EXISTS (SELECT 1 FROM guardianships
             WHERE guardian_user_id IN (v_g4_guardian, v_g4_helper)) THEN
    RAISE EXCEPTION 'G4 FAIL: a guardianship outlived one of its sides';
  END IF;
  RAISE NOTICE 'G4 PASS — account deletion rules hold, and the rows go with either side';

  -- ===== G5 ===============================================================
  -- v_guardian holds 2 active rows (the child, the adult). Add 8 more to reach 10.
  FOR i IN 1..9 LOOP
    v_kid := test.dependent('Kid', i::text);
    v_kids := v_kids || v_kid;
  END LOOP;

  FOR i IN 1..8 LOOP
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
      VALUES (v_guardian, test.pid(v_kids[i]), 'parent', 'minor')
    RETURNING id INTO v_g_tenth;
  END LOOP;

  SELECT count(*) INTO v_count FROM guardianships
  WHERE guardian_user_id = v_guardian AND status = 'active';
  IF v_count <> 10 THEN
    RAISE EXCEPTION 'G5 FAIL: guardian holds % active rows (expected 10)', v_count;
  END IF;

  BEGIN
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
      VALUES (v_guardian, test.pid(v_kids[9]), 'parent', 'minor');
    RAISE EXCEPTION 'G5 FAIL: an 11th active guardianship was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GUARDIANSHIP_LIMIT_REACHED%' THEN RAISE; END IF;
  END;

  -- A revoked row frees a place, and a claimed row doesn't take one.
  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_g_tenth;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_guardian, test.pid(v_kids[9]), 'parent', 'minor');

  BEGIN
    UPDATE guardianships SET status = 'active', revoked_at = NULL WHERE id = v_g_tenth;
    RAISE EXCEPTION 'G5 FAIL: reactivating a revoked row went past the cap';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GUARDIANSHIP_LIMIT_REACHED%' THEN RAISE; END IF;
  END;

  UPDATE guardianships SET status = 'claimed' WHERE id = v_g_adult;
  UPDATE guardianships SET status = 'active', revoked_at = NULL WHERE id = v_g_tenth;

  -- Editing an active row in place isn't a new place.
  UPDATE guardianships SET relationship = 'legal_guardian' WHERE id = v_g_child;
  UPDATE guardianships SET status = 'active' WHERE id = v_g_child;
  RAISE NOTICE 'G5 PASS — at most 10 active guardianships per guardian';

  -- ===== G6 ===============================================================
  SELECT count(*) INTO v_count FROM audit_logs
  WHERE table_name = 'guardianships' AND record_id = v_g_child::text AND action = 'INSERT';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'G6 FAIL: % INSERT audit rows for the guardianship (expected 1)', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM audit_logs
  WHERE table_name = 'guardianships' AND record_id = v_g_tenth::text AND action = 'UPDATE';
  IF v_count < 2 THEN
    RAISE EXCEPTION 'G6 FAIL: % UPDATE audit rows for the revoked and restored row (expected 2+)', v_count;
  END IF;
  RAISE NOTICE 'G6 PASS — guardianship writes are audited';

  -- ===== G7 ===============================================================
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_guardian_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM guardianships;
  RESET ROLE;
  IF v_count <> 11 THEN
    RAISE EXCEPTION 'G7 FAIL: guardian sees % rows (expected their 11)', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_adult_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM guardianships;
  RESET ROLE;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'G7 FAIL: the adult dependent sees % rows (expected 1)', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_stranger_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM guardianships;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'G7 FAIL: an unrelated user sees % rows (expected 0)', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_guardian_auth, 'role', 'authenticated')::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                               authorisation_method)
      VALUES (v_guardian, test.pid(v_stranger), 'carer', 'authorised', 'guardian_attestation');
    RAISE EXCEPTION 'G7 FAIL: a client inserted a guardianship';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_g_child;
    RAISE EXCEPTION 'G7 FAIL: a client updated a guardianship';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);

  FOREACH v_type IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
    IF has_table_privilege('authenticated', 'guardianships', v_type)
       OR has_table_privilege('anon', 'guardianships', v_type) THEN
      RAISE EXCEPTION 'G7 FAIL: a client role holds % on guardianships', v_type;
    END IF;
  END LOOP;
  RAISE NOTICE 'G7 PASS — guardian and dependent read, nobody else, no client writes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
