-- =============================================================================
-- Identity documents (#1037): one person, one player record.
--
-- Covers:
--   I1  the three id_* columns are set together or not at all, and only a
--       hash fits in id_hash
--   I2  a second account can't add the same person (23505 on
--       uq_player_details_identity), and nothing of the attempt is left
--   I3  the same hash doesn't collide between an nric and a passport (two
--       countries' equal passport numbers hash differently, in the app)
--   I4  a player with an account and a dependent can't share a document
--   I5  create_dependent refuses a missing document (INVALID_DEPENDENT)
--   I6  adding a removed dependent again with the same document brings them
--       back under any spelling of the name, and keeps the document on file
--       when the names match but the document doesn't
--   I7  a removed dependent with no document gets the new one, and the
--       nationality given with it only if theirs is missing
--
-- Runs inside a transaction that ROLLBACKs. On success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_dob        date := current_date - interval '10 years';
  v_a          uuid;
  v_b          uuid;
  v_kid        uuid;
  v_old        uuid;
  v_res        jsonb;
  v_before     bigint;
  v_constraint text;
  v_row        record;
BEGIN
  v_a := test.account('identity-a@test.local', 'Ann', 'Alpha');
  v_b := test.account('identity-b@test.local', 'Ben', 'Bravo');

  UPDATE player_details
     SET id_type = NULL, id_hash = NULL, id_last4 = NULL
   WHERE player_id IN (test.player_of(v_a), test.player_of(v_b));

  -- ===== I1 ===============================================================
  BEGIN
    UPDATE player_details SET id_hash = test.id_hash('i1'), id_last4 = '0001'
     WHERE player_id = test.player_of(v_a);
    RAISE EXCEPTION 'I1 FAIL: a document without its type was stored';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE player_details
       SET id_type = 'nric', id_hash = '880101145678', id_last4 = '5678'
     WHERE player_id = test.player_of(v_a);
    RAISE EXCEPTION 'I1 FAIL: a plain number was stored as the hash';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'I1 PASS: a document is stored whole, with a real hash, or not at all';

  -- ===== I2 ===============================================================
  v_res := create_dependent(v_a, 'Kim', 'Kid', v_dob, 'parent', 'minor', '2026-12-28',
                            'nric', test.id_hash('kim'), '1234');
  v_kid := (v_res ->> 'dependent_id')::uuid;
  SELECT id_type, id_hash, id_last4 INTO v_row
    FROM player_details WHERE player_id = v_kid;
  IF v_row.id_type <> 'nric' OR v_row.id_hash <> test.id_hash('kim')
     OR v_row.id_last4 <> '1234' THEN
    RAISE EXCEPTION 'I2 FAIL: the document stored is %', row_to_json(v_row);
  END IF;

  SELECT count(*) INTO v_before FROM players;
  BEGIN
    PERFORM create_dependent(v_b, 'Kimberly', 'Kid', v_dob, 'parent', 'minor', '2026-12-28',
                             'nric', test.id_hash('kim'), '1234');
    RAISE EXCEPTION 'I2 FAIL: two accounts added the same person';
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'uq_player_details_identity' THEN
      RAISE EXCEPTION 'I2 FAIL: refused by %', v_constraint;
    END IF;
  END;
  IF (SELECT count(*) FROM players) <> v_before THEN
    RAISE EXCEPTION 'I2 FAIL: the refused attempt left a player behind';
  END IF;
  RAISE NOTICE 'I2 PASS: a second account can''t add the same person';

  -- ===== I3 ===============================================================
  PERFORM create_dependent(v_b, 'Same', 'Passport', v_dob, 'parent', 'minor', '2026-12-28',
                           'passport', test.id_hash('kim'), '1234');
  RAISE NOTICE 'I3 PASS: the hash is unique within its type';

  -- ===== I4 ===============================================================
  BEGIN
    UPDATE player_details
       SET id_type = 'nric', id_hash = test.id_hash('kim'), id_last4 = '1234'
     WHERE player_id = test.player_of(v_b);
    RAISE EXCEPTION 'I4 FAIL: an account holder took a dependent''s document';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'I4 PASS: account holders and dependents share one rule';

  -- ===== I5 ===============================================================
  BEGIN
    PERFORM create_dependent(v_a, 'No', 'Document', v_dob, 'parent', 'minor', '2026-12-28',
                             'nric', NULL, NULL);
    RAISE EXCEPTION 'I5 FAIL: a dependent was added without a document';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'INVALID_DEPENDENT%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'I5 PASS: a dependent needs a document';

  -- ===== I6 ===============================================================
  PERFORM revoke_dependent(v_a, v_kid);
  v_res := create_dependent(v_a, 'Kimmy', 'Kidd', v_dob, 'parent', 'minor', '2026-12-28',
                            'nric', test.id_hash('kim'), '1234');
  IF NOT (v_res ->> 'reactivated')::boolean OR (v_res ->> 'dependent_id')::uuid <> v_kid THEN
    RAISE EXCEPTION 'I6 FAIL: the same document made a new player: %', v_res;
  END IF;

  PERFORM revoke_dependent(v_a, v_kid);
  v_res := create_dependent(v_a, 'Kim', 'Kid', v_dob, 'parent', 'minor', '2026-12-28',
                            'passport', test.id_hash('kim-passport'), '9999');
  IF NOT (v_res ->> 'reactivated')::boolean OR (v_res ->> 'dependent_id')::uuid <> v_kid THEN
    RAISE EXCEPTION 'I6 FAIL: the same name and birthday made a new player: %', v_res;
  END IF;
  IF (SELECT id_hash FROM player_details WHERE player_id = v_kid) <> test.id_hash('kim') THEN
    RAISE EXCEPTION 'I6 FAIL: adding a dependent again replaced their document';
  END IF;
  RAISE NOTICE 'I6 PASS: a removed dependent comes back with the document on file';

  -- ===== I7 ===============================================================
  v_old := test.dependent('Olga', 'Older', v_dob);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, status, revoked_at)
  VALUES (v_a, v_old, 'parent', 'minor', 'revoked', now());
  UPDATE player_details
     SET id_type = NULL, id_hash = NULL, id_last4 = NULL
   WHERE player_id = v_old;
  UPDATE players SET nationality = NULL WHERE id = v_old;
  PERFORM create_dependent(v_a, 'Olga', 'Older', v_dob, 'parent', 'minor', '2026-12-28',
                           'nric', test.id_hash('olga'), '4321', p_nationality => 'SG');
  IF (SELECT id_last4 FROM player_details WHERE player_id = v_old) IS DISTINCT FROM '4321' THEN
    RAISE EXCEPTION 'I7 FAIL: a returning dependent with no document didn''t get one';
  END IF;
  IF (SELECT nationality FROM players WHERE id = v_old) IS DISTINCT FROM 'SG' THEN
    RAISE EXCEPTION 'I7 FAIL: the nationality hashed with the document wasn''t kept';
  END IF;

  PERFORM revoke_dependent(v_a, v_old);
  UPDATE player_details
     SET id_type = NULL, id_hash = NULL, id_last4 = NULL
   WHERE player_id = v_old;
  PERFORM create_dependent(v_a, 'Olga', 'Older', v_dob, 'parent', 'minor', '2026-12-28',
                           'nric', test.id_hash('olga'), '4321', p_nationality => 'TH');
  IF (SELECT nationality FROM players WHERE id = v_old) <> 'SG' THEN
    RAISE EXCEPTION 'I7 FAIL: adding a dependent again replaced their nationality';
  END IF;
  RAISE NOTICE 'I7 PASS: a returning dependent with no document gets one';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
