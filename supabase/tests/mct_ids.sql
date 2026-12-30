-- =============================================================================
-- DB regression test: MCT IDs (#1260, 524_mct_id.sql)
--
--   M1  no nationality, no ID; saving one gives the next number of that
--       country, to account holders and dependents alike
--   M2  a corrected nationality keeps the ID, letters included
--   M3  nobody can change or remove an ID, write one that was never given out,
--       or write one another player has
--   M4  a deleted player's ID isn't given to anyone else
--   M5  only the server reads the counters; anyone may read a player's ID
--   M6  after a claim (#1038) the player has the old profile's ID, or the new
--       one's if the old profile had none. Skipped until approve_profile_claim
--       exists
--
-- The migration's own numbering of existing players can't be replayed here: it
-- ran before this suite.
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

CREATE FUNCTION pg_temp.player(p_nationality text) RETURNS uuid
LANGUAGE sql AS $$
  WITH p AS (
    INSERT INTO players (first_name, last_name, nationality) VALUES ('Mia', 'Id', p_nationality) RETURNING id
  ), d AS (
    INSERT INTO player_details (player_id, date_of_birth) SELECT id, DATE '1990-01-01' FROM p
  )
  SELECT id FROM p;
$$;

CREATE FUNCTION pg_temp.id_of(p_player uuid) RETURNS text
LANGUAGE sql AS $$ SELECT mct_id FROM players WHERE id = p_player $$;

DO $$
DECLARE
  v_a     uuid;
  v_b     uuid;
  v_c     uuid;
  v_user  uuid;
  v_admin uuid := test.admin();
  v_req   uuid;
  v_own   text;
BEGIN
  -- XA and XB are codes no country has, so the numbers start at the first one.
  -- ===== M1 =================================================================
  v_a := pg_temp.player(NULL);
  IF pg_temp.id_of(v_a) IS NOT NULL THEN
    RAISE EXCEPTION 'M1 FAIL: no nationality should mean no ID';
  END IF;
  UPDATE players SET nationality = 'XA' WHERE id = v_a;
  v_b := pg_temp.player('XA');
  v_c := pg_temp.player('XB');
  v_user := test.account('mct-1@test.local', 'Ann', 'Account');
  UPDATE players SET nationality = NULL WHERE user_id = v_user;
  IF ARRAY[pg_temp.id_of(v_a), pg_temp.id_of(v_b), pg_temp.id_of(v_c)]
     <> ARRAY['XA10000001', 'XA10000002', 'XB10000001'] THEN
    RAISE EXCEPTION 'M1 FAIL: got %, %, %', pg_temp.id_of(v_a), pg_temp.id_of(v_b), pg_temp.id_of(v_c);
  END IF;
  IF pg_temp.id_of(test.player_of(v_user)) IS NULL
     OR pg_temp.id_of(test.dependent('Kid', 'Dependent')) NOT LIKE 'MY1%' THEN
    RAISE EXCEPTION 'M1 FAIL: an account holder and a dependent with a nationality each need an ID';
  END IF;
  RAISE NOTICE 'M1 PASS — the first nationality gives the next number of that country';

  -- ===== M2 =================================================================
  UPDATE players SET nationality = 'XB' WHERE id = v_a;
  IF pg_temp.id_of(v_a) <> 'XA10000001'
     OR (SELECT last_number FROM mct_id_counters WHERE country = 'XB') <> 10000001 THEN
    RAISE EXCEPTION 'M2 FAIL: a corrected nationality should change nothing';
  END IF;
  RAISE NOTICE 'M2 PASS — a corrected nationality keeps the ID';

  -- ===== M3 =================================================================
  PERFORM pg_temp.expect_error('M3 change', pg_temp.error_of(format(
    'UPDATE players SET mct_id = ''XA10000002'' WHERE id = %L', v_a)), 'P0001%MCT_ID_FIXED%');
  PERFORM pg_temp.expect_error('M3 remove', pg_temp.error_of(format(
    'UPDATE players SET mct_id = NULL WHERE id = %L', v_a)), 'P0001%MCT_ID_FIXED%');
  v_c := pg_temp.player(NULL);
  PERFORM pg_temp.expect_error('M3 not given out', pg_temp.error_of(format(
    'UPDATE players SET mct_id = ''XA10000009'' WHERE id = %L', v_c)), 'P0001%MCT_ID_NOT_ISSUED%');
  PERFORM pg_temp.expect_error('M3 taken', pg_temp.error_of(format(
    'UPDATE players SET mct_id = ''XA10000002'' WHERE id = %L', v_c)), '23505%uq_players_mct_id%');
  RAISE NOTICE 'M3 PASS — an ID is fixed, and can''t be made up or shared';

  -- ===== M4 =================================================================
  DELETE FROM players WHERE id = v_b;
  IF pg_temp.id_of(pg_temp.player('XA')) <> 'XA10000003' THEN
    RAISE EXCEPTION 'M4 FAIL: a deleted player''s number was given out again';
  END IF;
  RAISE NOTICE 'M4 PASS — a deleted player''s ID stays unused';

  -- ===== M6 =================================================================
  IF to_regprocedure('approve_profile_claim(uuid, uuid, text, text)') IS NULL THEN
    RAISE NOTICE 'M6 SKIPPED — claiming an old profile (#1038) isn''t there yet';
  ELSE
    v_user := test.account('mct-2@test.local', 'Old', 'Known');
    v_c := pg_temp.player('XA');
    INSERT INTO profile_claim_requests (player_id, user_id) VALUES (v_c, v_user) RETURNING id INTO v_req;
    EXECUTE 'SELECT approve_profile_claim($1, $2)' USING v_req, v_admin;
    IF pg_temp.id_of(v_c) <> 'XA10000004' THEN
      RAISE EXCEPTION 'M6 FAIL: the old profile should keep its ID, got %', pg_temp.id_of(v_c);
    END IF;

    v_user := test.account('mct-3@test.local', 'Old', 'Unknown');
    v_own := pg_temp.id_of(test.player_of(v_user));
    v_c := pg_temp.player(NULL);
    INSERT INTO profile_claim_requests (player_id, user_id) VALUES (v_c, v_user) RETURNING id INTO v_req;
    EXECUTE 'SELECT approve_profile_claim($1, $2)' USING v_req, v_admin;
    IF v_own IS NULL OR pg_temp.id_of(v_c) IS DISTINCT FROM v_own THEN
      RAISE EXCEPTION 'M6 FAIL: an old profile with no ID should take %, got %. approve_profile_claim must set mct_id = coalesce(v_old.mct_id, v_new.mct_id) where it sets the nationality', v_own, pg_temp.id_of(v_c);
    END IF;
    RAISE NOTICE 'M6 PASS — a claim keeps the old profile''s ID, or takes the new one''s';
  END IF;

  -- ===== M5 =================================================================
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.expect_error('M5 counters', pg_temp.error_of('SELECT * FROM mct_id_counters'), '42501%');
  IF pg_temp.id_of(v_a) <> 'XA10000001' THEN
    RAISE EXCEPTION 'M5 FAIL: a player''s ID is public';
  END IF;
  RESET ROLE;
  RAISE NOTICE 'M5 PASS — the counters are the server''s, the ID is public';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
