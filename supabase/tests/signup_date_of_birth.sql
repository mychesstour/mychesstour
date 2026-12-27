-- =============================================================================
-- Regression test for the date of birth taken at signup (#710).
--
-- Signup asks for a date of birth, and an account holder must be 18 or over.
-- The route refuses an under-18 date first; handle_new_user is the backstop for
-- an auth user created any other way.
--
-- Covers:
--   D1  handle_new_user copies date_of_birth from auth metadata onto
--       player_details (#1083)
--   D2  no date_of_birth in the metadata refuses the signup
--       (DATE_OF_BIRTH_REQUIRED): player_details.date_of_birth is required
--   D3  an under-18 date of birth refuses the signup and creates no users row;
--       the day before the 18th birthday is refused and the birthday itself
--       isn't (today is the database's current_date)
--   D4  a value that isn't a date refuses the signup
--   D5  the checks made at commit pass for a committing role with no rights on
--       our tables, as Supabase Auth's is, both when an account is created and
--       when one that owns nothing but has a staff role is deleted
--   D6  they still refuse a player with no player_details row for that role
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- Inserts into auth.users directly to fire on_auth_user_created; that is what
-- the signup route does through the Auth API.
-- =============================================================================

BEGIN;

-- Stands in for supabase_auth_admin, which the SQL editor's role can't become.
CREATE ROLE test_committer NOLOGIN;
GRANT test_committer TO CURRENT_USER;

DO $$
DECLARE
  v_org         uuid;
  v_owner       uuid;
  v_today       date := current_date;
  v_turns_18    date := (current_date - interval '18 years')::date;
  v_auth        uuid;
  v_dob         date;
  v_refused     boolean;
BEGIN
  -- ---- D1: the date of birth reaches player_details ----------------------
  v_auth := gen_random_uuid();
  INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (v_auth, 'dob-d1@test.local',
            '{"first_name":"D","last_name":"One","date_of_birth":"1990-05-17"}'::jsonb);
  SELECT d.date_of_birth INTO v_dob
  FROM players p JOIN player_details d ON d.player_id = p.id
  WHERE p.user_id = v_auth;
  IF v_dob IS DISTINCT FROM DATE '1990-05-17' THEN
    RAISE EXCEPTION 'D1 FAIL: date_of_birth = % (expected 1990-05-17)', v_dob;
  END IF;
  RAISE NOTICE 'D1 PASS — signup stores the date of birth';

  -- ---- D2: no date of birth refuses the signup ---------------------------
  v_refused := false;
  BEGIN
    INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (gen_random_uuid(), 'dob-d2@test.local', '{"first_name":"D","last_name":"Two"}'::jsonb);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'DATE_OF_BIRTH_REQUIRED%' THEN
      RAISE EXCEPTION 'D2 FAIL: wrong error for a signup with no date of birth: %', SQLERRM;
    END IF;
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'D2 FAIL: a signup with no date of birth was accepted';
  END IF;
  RAISE NOTICE 'D2 PASS — no date of birth in the metadata refuses the signup';

  -- ---- D3: under 18 is refused, the 18th birthday isn't -------------------
  v_auth := gen_random_uuid();
  v_refused := false;
  BEGIN
    INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (v_auth, 'dob-d3a@test.local',
              jsonb_build_object('first_name', 'D', 'last_name', 'ThreeA',
                                 'date_of_birth', (v_turns_18 + 1)::text));
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%UNDER_18%' THEN
      RAISE EXCEPTION 'D3 FAIL: wrong error for an under-18 date of birth: %', SQLERRM;
    END IF;
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'D3 FAIL: a signup the day before the 18th birthday was accepted';
  END IF;
  IF EXISTS (SELECT 1 FROM users WHERE id = v_auth) THEN
    RAISE EXCEPTION 'D3 FAIL: a refused signup left a users row';
  END IF;

  v_auth := gen_random_uuid();
  v_refused := false;
  BEGIN
    INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (v_auth, 'dob-d3b@test.local',
              jsonb_build_object('first_name', 'D', 'last_name', 'ThreeB',
                                 'date_of_birth', v_today::text));
  EXCEPTION WHEN raise_exception THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'D3 FAIL: a signup born today was accepted';
  END IF;

  v_auth := gen_random_uuid();
  INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (v_auth, 'dob-d3c@test.local',
            jsonb_build_object('first_name', 'D', 'last_name', 'ThreeC',
                               'date_of_birth', v_turns_18::text));
  SELECT d.date_of_birth INTO v_dob
  FROM players p JOIN player_details d ON d.player_id = p.id
  WHERE p.user_id = v_auth;
  IF v_dob IS DISTINCT FROM v_turns_18 THEN
    RAISE EXCEPTION 'D3 FAIL: a signup on the 18th birthday was not stored (dob %)', v_dob;
  END IF;
  RAISE NOTICE 'D3 PASS — under 18 refused, 18 today accepted';

  -- ---- D4: a value that isn't a date is refused ---------------------------
  v_auth := gen_random_uuid();
  v_refused := false;
  BEGIN
    INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (v_auth, 'dob-d4@test.local',
              '{"first_name":"D","last_name":"Four","date_of_birth":"2000-02-30"}'::jsonb);
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'D4 FAIL: a signup with 2000-02-30 as its date of birth was accepted';
  END IF;
  RAISE NOTICE 'D4 PASS — a value that isn''t a date refuses the signup';

  -- ---- D5: the commit checks don't need the committing role's rights ------
  -- SET CONSTRAINTS ... IMMEDIATE runs the waiting checks now, as the current
  -- role, which is what COMMIT does.
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  v_auth := gen_random_uuid();
  INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (v_auth, 'dob-d5@test.local',
            '{"first_name":"D","last_name":"Five","date_of_birth":"1990-05-17"}'::jsonb);
  BEGIN
    SET LOCAL ROLE test_committer;
    SET CONSTRAINTS ALL IMMEDIATE;
    RESET ROLE;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'D5 FAIL: a signup can''t commit as a role with no rights on our tables: %', SQLERRM;
  END;
  SET CONSTRAINTS ALL DEFERRED;

  v_owner := test.account('dob-d5-owner@test.local');
  v_org := test.organization('D5 Org');
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_auth, 'admin', v_org);
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  DELETE FROM auth.users WHERE id = v_auth;
  BEGIN
    SET LOCAL ROLE test_committer;
    SET CONSTRAINTS ALL IMMEDIATE;
    RESET ROLE;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'D5 FAIL: deleting a staff account can''t commit as a role with no rights on our tables: %', SQLERRM;
  END;
  SET CONSTRAINTS ALL DEFERRED;
  RAISE NOTICE 'D5 PASS — signup and account deletion commit as a role with no rights on our tables';

  -- ---- D6: the check still refuses a player with no details ---------------
  v_refused := false;
  BEGIN
    INSERT INTO players (first_name, last_name) VALUES ('D', 'Six');
    SET LOCAL ROLE test_committer;
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'PLAYER_DETAILS_MISSING%' THEN
      RAISE EXCEPTION 'D6 FAIL: wrong error for a player with no details: %', SQLERRM;
    END IF;
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'D6 FAIL: a player with no player_details row was accepted';
  END IF;
  RAISE NOTICE 'D6 PASS — a player with no details is still refused at commit';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
