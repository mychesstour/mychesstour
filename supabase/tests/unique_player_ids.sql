-- =============================================================================
-- Regression test for one player per FIDE ID and per national rating id
-- (#781, #1082).
--
-- Covers:
--   U1  any number of players can leave fide_id and the national rating id NULL
--   U2  giving a second profile a FIDE ID another profile holds fails with
--       unique_violation (23505)
--   U3  the same for an MCF ID (national_rating_id within country MY)
--   U4  a profile can be saved again with its own IDs unchanged
--   U5  once the holder clears the ID, another profile can take it
--   U6  an id needs its federation's record (fide_players / national_players),
--       and a national id needs its country
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- Inserts into auth.users directly to fire on_auth_user_created, which creates
-- the users and players rows the scenarios update.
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
  -- Ids can only be claimed once the federations' records hold them.
  INSERT INTO fide_players (id, name) VALUES (v_fide, 'Alpha, Uniq');
  INSERT INTO national_players (id, country, name) VALUES (v_mcf, 'MY', 'Uniq Alpha');

  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    (v_auth_a, 'unique-ids-a@test.local', '{"first_name":"Uniq","last_name":"Alpha","date_of_birth":"1990-01-01"}'::jsonb),
    (v_auth_b, 'unique-ids-b@test.local', '{"first_name":"Uniq","last_name":"Bravo","date_of_birth":"1990-01-01"}'::jsonb),
    (v_auth_c, 'unique-ids-c@test.local', '{"first_name":"Uniq","last_name":"Charlie","date_of_birth":"1990-01-01"}'::jsonb);
  SELECT id INTO STRICT v_user_a FROM users WHERE id = v_auth_a;
  SELECT id INTO STRICT v_user_b FROM users WHERE id = v_auth_b;
  SELECT id INTO STRICT v_user_c FROM users WHERE id = v_auth_c;

  -- ---- U1: several NULL IDs are allowed ------------------------------------
  UPDATE players SET fide_id = NULL, national_rating_id = NULL, national_rating_country = NULL
  WHERE user_id IN (v_user_a, v_user_b, v_user_c);
  IF (SELECT count(*) FROM players
      WHERE user_id IN (v_user_a, v_user_b, v_user_c)
        AND fide_id IS NULL AND national_rating_id IS NULL) <> 3 THEN
    RAISE EXCEPTION 'U1 FAIL: expected three profiles with no FIDE or MCF ID';
  END IF;
  RAISE NOTICE 'U1 PASS — several profiles can leave both IDs empty';

  UPDATE players SET fide_id = v_fide, national_rating_id = v_mcf, national_rating_country = 'MY'
  WHERE user_id = v_user_a;

  -- ---- U2: a taken FIDE ID is refused ---------------------------------------
  v_refused := false;
  BEGIN
    UPDATE players SET fide_id = v_fide WHERE user_id = v_user_b;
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
    UPDATE players SET national_rating_id = v_mcf, national_rating_country = 'MY'
    WHERE user_id = v_user_b;
  EXCEPTION WHEN unique_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U3 FAIL: a second profile took MCF ID %', v_mcf;
  END IF;
  RAISE NOTICE 'U3 PASS — an MCF ID already held by another profile is refused';

  -- ---- U4: the holder can save its own IDs again ----------------------------
  UPDATE players SET fide_id = v_fide, national_rating_id = v_mcf, national_rating_country = 'MY', gender = 'male'
  WHERE user_id = v_user_a;
  RAISE NOTICE 'U4 PASS — a profile can be saved with its own IDs unchanged';

  -- ---- U5: a released ID can be taken ---------------------------------------
  UPDATE players SET fide_id = NULL, national_rating_id = NULL, national_rating_country = NULL
  WHERE user_id = v_user_a;
  UPDATE players SET fide_id = v_fide, national_rating_id = v_mcf, national_rating_country = 'MY'
  WHERE user_id = v_user_c;
  SELECT user_id INTO v_holder FROM players
  WHERE fide_id = v_fide AND national_rating_id = v_mcf AND national_rating_country = 'MY';
  IF v_holder IS DISTINCT FROM v_user_c THEN
    RAISE EXCEPTION 'U5 FAIL: expected the released IDs on the third profile (found %)', v_holder;
  END IF;
  RAISE NOTICE 'U5 PASS — once released, an ID can be taken by another profile';

  -- ---- U6: the federation's record and the country --------------------------
  v_refused := false;
  BEGIN
    UPDATE players SET fide_id = v_fide - 10 WHERE user_id = v_user_b;
  EXCEPTION WHEN foreign_key_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U6 FAIL: a FIDE ID with no fide_players row was claimed';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE players SET national_rating_id = v_mcf - 10, national_rating_country = 'MY'
    WHERE user_id = v_user_b;
  EXCEPTION WHEN foreign_key_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U6 FAIL: a national id with no national_players row was claimed';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE players SET national_rating_id = v_mcf WHERE user_id = v_user_b;
  EXCEPTION WHEN check_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U6 FAIL: a national id was saved without its country';
  END IF;
  RAISE NOTICE 'U6 PASS — ids need their federation''s record, national ids their country';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
