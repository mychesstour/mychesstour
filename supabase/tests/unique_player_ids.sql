-- =============================================================================
-- Regression test for one player per FIDE ID and per national rating id
-- (#781, #1082).
--
-- Covers:
--   U1  any number of players can have no FIDE ID and no national rating ID
--   U2  giving a second profile a FIDE ID another profile has verified fails
--       with unique_violation (23505)
--   U3  the same for a verified national rating ID within its country (#1247)
--   U4  a profile can be saved again with its own IDs unchanged
--   U5  once the holder clears the ID, another profile can take it
--   U6  a FIDE ID needs its fide_players row, and a national rating ID its country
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
  v_national integer := 2147480002;
  v_refused boolean;
  v_holder  uuid;
BEGIN
  -- Ids can only be claimed once the federations' records hold them.
  INSERT INTO fide_players (id, name) VALUES (v_fide, 'Alpha, Uniq');
  INSERT INTO national_players (id, country, name) VALUES (v_national, 'MY', 'Uniq Alpha');

  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    (v_auth_a, 'unique-ids-a@test.local', '{"first_name":"Uniq","last_name":"Alpha","date_of_birth":"1990-01-01"}'::jsonb),
    (v_auth_b, 'unique-ids-b@test.local', '{"first_name":"Uniq","last_name":"Bravo","date_of_birth":"1990-01-01"}'::jsonb),
    (v_auth_c, 'unique-ids-c@test.local', '{"first_name":"Uniq","last_name":"Charlie","date_of_birth":"1990-01-01"}'::jsonb);
  SELECT id INTO STRICT v_user_a FROM users WHERE id = v_auth_a;
  SELECT id INTO STRICT v_user_b FROM users WHERE id = v_auth_b;
  SELECT id INTO STRICT v_user_c FROM users WHERE id = v_auth_c;

  -- ---- U1: several NULL IDs are allowed ------------------------------------
  UPDATE players SET fide_id = NULL
  WHERE user_id IN (v_user_a, v_user_b, v_user_c);
  IF (SELECT count(*) FROM players
      WHERE user_id IN (v_user_a, v_user_b, v_user_c)
        AND fide_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM player_national_rating_ids n WHERE n.player_id = players.id)) <> 3 THEN
    RAISE EXCEPTION 'U1 FAIL: expected three profiles with no FIDE or national rating ID';
  END IF;
  RAISE NOTICE 'U1 PASS — several profiles can leave both IDs empty';

  UPDATE players SET fide_id = v_fide, fide_rating_verified = true WHERE user_id = v_user_a;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  VALUES (test.player_of(v_user_a), 'MY', v_national, true);

  -- ---- U2: a taken FIDE ID is refused ---------------------------------------
  v_refused := false;
  BEGIN
    UPDATE players SET fide_id = v_fide, fide_rating_verified = true WHERE user_id = v_user_b;
  EXCEPTION WHEN unique_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U2 FAIL: a second profile took FIDE ID %', v_fide;
  END IF;
  RAISE NOTICE 'U2 PASS — a FIDE ID already held by another profile is refused';

  -- ---- U3: a taken national rating ID is refused -----------------------------------
  v_refused := false;
  BEGIN
    INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
    VALUES (test.player_of(v_user_b), 'MY', v_national, true);
  EXCEPTION WHEN unique_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U3 FAIL: a second profile took national rating ID %', v_national;
  END IF;
  RAISE NOTICE 'U3 PASS — a national rating ID already held by another profile is refused';

  -- ---- U4: the holder can save its own IDs again ----------------------------
  UPDATE players SET fide_id = v_fide, gender = 'male' WHERE user_id = v_user_a;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  VALUES (test.player_of(v_user_a), 'MY', v_national, true)
  ON CONFLICT (player_id, country) DO UPDATE SET national_rating_id = EXCLUDED.national_rating_id, verified = EXCLUDED.verified;
  RAISE NOTICE 'U4 PASS — a profile can be saved with its own IDs unchanged';

  -- ---- U5: a released ID can be taken ---------------------------------------
  UPDATE players SET fide_id = NULL, fide_rating_verified = false WHERE user_id = v_user_a;
  DELETE FROM player_national_rating_ids WHERE player_id = test.player_of(v_user_a);
  UPDATE players SET fide_id = v_fide, fide_rating_verified = true WHERE user_id = v_user_c;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  VALUES (test.player_of(v_user_c), 'MY', v_national, true);
  SELECT p.user_id INTO v_holder FROM players p
  JOIN player_national_rating_ids n ON n.player_id = p.id
  WHERE p.fide_id = v_fide AND n.national_rating_id = v_national AND n.country = 'MY';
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
    INSERT INTO player_national_rating_ids (player_id, national_rating_id) VALUES (test.player_of(v_user_b), v_national);
  EXCEPTION WHEN not_null_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'U6 FAIL: a national rating id was saved without its country';
  END IF;
  RAISE NOTICE 'U6 PASS — FIDE ids need their record, national rating IDs their country';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
