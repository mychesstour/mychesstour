-- =============================================================================
-- Regression test for one player profile per FIDE ID and per MCF ID (#781).
--
-- Covers:
--   U1  any number of profiles can leave fide_id and mcf_id NULL
--   U2  giving a second profile a FIDE ID another profile holds fails with
--       unique_violation (23505)
--   U3  the same for an MCF ID
--   U4  a profile can be saved again with its own IDs unchanged
--   U5  once the holder clears the ID, another profile can take it
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- Inserts into auth.users directly to fire on_auth_user_created, which creates
-- the users and player_profiles rows the scenarios update.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_auth_a  uuid := gen_random_uuid();
  v_auth_b  uuid := gen_random_uuid();
  v_auth_c  uuid := gen_random_uuid();
  v_user_a  uuid;
  v_user_b  uuid;
  v_user_c  uuid;
  v_fide    integer := 2147480001;
  v_mcf     integer := 2147480002;
  v_refused boolean;
  v_holder  uuid;
BEGIN
  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    (v_auth_a, 'unique-ids-a@test.local', '{"first_name":"Uniq","last_name":"Alpha"}'::jsonb),
    (v_auth_b, 'unique-ids-b@test.local', '{"first_name":"Uniq","last_name":"Bravo"}'::jsonb),
    (v_auth_c, 'unique-ids-c@test.local', '{"first_name":"Uniq","last_name":"Charlie"}'::jsonb);
  SELECT id INTO STRICT v_user_a FROM users WHERE id = v_auth_a;
  SELECT id INTO STRICT v_user_b FROM users WHERE id = v_auth_b;
  SELECT id INTO STRICT v_user_c FROM users WHERE id = v_auth_c;

  -- ---- U1: several NULL IDs are allowed ------------------------------------
  UPDATE player_profiles SET fide_id = NULL, mcf_id = NULL
  WHERE user_id IN (v_user_a, v_user_b, v_user_c);
  IF (SELECT count(*) FROM player_profiles
      WHERE user_id IN (v_user_a, v_user_b, v_user_c)
        AND fide_id IS NULL AND mcf_id IS NULL) <> 3 THEN
    RAISE EXCEPTION 'U1 FAIL: expected three profiles with no FIDE or MCF ID';
  END IF;
  RAISE NOTICE 'U1 PASS — several profiles can leave both IDs empty';

  UPDATE player_profiles SET fide_id = v_fide, mcf_id = v_mcf
  WHERE user_id = v_user_a;

  -- ---- U2: a taken FIDE ID is refused ---------------------------------------
  v_refused := false;
  BEGIN
    UPDATE player_profiles SET fide_id = v_fide WHERE user_id = v_user_b;
  EXCEPTION WHEN unique_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U2 FAIL: a second profile took FIDE ID %', v_fide;
  END IF;
  RAISE NOTICE 'U2 PASS — a FIDE ID already held by another profile is refused';

  -- ---- U3: a taken MCF ID is refused ----------------------------------------
  v_refused := false;
  BEGIN
    UPDATE player_profiles SET mcf_id = v_mcf WHERE user_id = v_user_b;
  EXCEPTION WHEN unique_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U3 FAIL: a second profile took MCF ID %', v_mcf;
  END IF;
  RAISE NOTICE 'U3 PASS — an MCF ID already held by another profile is refused';

  -- ---- U4: the holder can save its own IDs again ----------------------------
  UPDATE player_profiles SET fide_id = v_fide, mcf_id = v_mcf, gender = 'male'
  WHERE user_id = v_user_a;
  RAISE NOTICE 'U4 PASS — a profile can be saved with its own IDs unchanged';

  -- ---- U5: a released ID can be taken ---------------------------------------
  UPDATE player_profiles SET fide_id = NULL, mcf_id = NULL WHERE user_id = v_user_a;
  UPDATE player_profiles SET fide_id = v_fide, mcf_id = v_mcf WHERE user_id = v_user_c;
  SELECT user_id INTO v_holder FROM player_profiles WHERE fide_id = v_fide AND mcf_id = v_mcf;
  IF v_holder IS DISTINCT FROM v_user_c THEN
    RAISE EXCEPTION 'U5 FAIL: expected the released IDs on the third profile (found %)', v_holder;
  END IF;
  RAISE NOTICE 'U5 PASS — once released, an ID can be taken by another profile';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
