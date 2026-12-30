-- =============================================================================
-- Regression test: FIDE and national ratings by month (#1005).
--
-- Covers:
--   R1  two syncs in one month leave one row with the later values; a sync in
--       the next month adds a row
--   R2  current_fide_ratings / current_national_ratings and the computed
--       relationships current_fide_rating / current_national_rating return the
--       latest month
--   R3  the CHECKs (positive ids and ratings, month on its first day), and a
--       FIDE rating needs FIDE's record in fide_players
--   R4  clients can read the tables and views but not write them
--   R5  players carries no rating columns, no stored FIDE name check (the
--       readers match the name against fide_players, #1082) and no national
--       id, which is in player_national_rating_ids (#1247); and nothing in the
--       database is named after one federation
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.expect_check(p_label text, p_constraint text, p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_name text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_name = CONSTRAINT_NAME;
    IF v_name IS DISTINCT FROM p_constraint THEN
      RAISE EXCEPTION '% FAIL: refused by % instead of %', p_label, v_name, p_constraint;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION '% FAIL: % was accepted', p_label, p_constraint;
END;
$$;

-- The sync's write: FIDE's record (the title is the player's), then one row
-- per FIDE id and month, the later sync winning.
CREATE FUNCTION pg_temp.sync(p_fide_id integer, p_month date, p_standard smallint, p_title chess_title)
RETURNS void
LANGUAGE sql AS $$
  UPDATE fide_players SET title = p_title WHERE id = p_fide_id;
  INSERT INTO fide_ratings (id, month, standard)
  VALUES (p_fide_id, p_month, p_standard)
  ON CONFLICT (id, month) DO UPDATE
    SET standard = EXCLUDED.standard,
        rapid    = EXCLUDED.rapid,
        blitz    = EXCLUDED.blitz;
$$;

DO $$
DECLARE
  v_user    uuid;
  v_player  players;
  v_this    date := date_trunc('month', current_date::timestamp)::date;
  v_next    date := (date_trunc('month', current_date::timestamp) + interval '1 month')::date;
  v_id      player_national_rating_ids;
  v_row     fide_ratings;
  v_failed  boolean;
BEGIN
  -- The federations' records come first: ratings and claims need the id in
  -- fide_players / national_players.
  INSERT INTO fide_players (id, name) VALUES (900001, 'History, One'), (900002, 'History, Two');
  INSERT INTO national_players (id, country, name)
    VALUES (700001, 'MY', 'History One'), (700002, 'MY', 'History Two');

  -- ===== R1: one row per month, the later sync winning =======================
  PERFORM pg_temp.sync(900001, v_this, 1500::smallint, NULL);
  PERFORM pg_temp.sync(900001, v_this, 1520::smallint, 'CM');
  IF (SELECT count(*) FROM fide_ratings WHERE id = 900001) <> 1 THEN
    RAISE EXCEPTION 'R1 FAIL: two syncs in one month left two rows';
  END IF;
  SELECT * INTO v_row FROM fide_ratings WHERE id = 900001;
  IF v_row.standard <> 1520 OR (SELECT title FROM fide_players WHERE id = 900001) IS DISTINCT FROM 'CM' THEN
    RAISE EXCEPTION 'R1 FAIL: the later sync did not win: %', row_to_json(v_row);
  END IF;
  PERFORM pg_temp.sync(900001, v_next, 1540::smallint, 'CM');
  IF (SELECT count(*) FROM fide_ratings WHERE id = 900001) <> 2 THEN
    RAISE EXCEPTION 'R1 FAIL: the next month did not add a row';
  END IF;
  RAISE NOTICE 'R1 PASS — one row per month, the next month adds one';

  -- ===== R2: the latest month ================================================
  IF (SELECT standard FROM current_fide_ratings WHERE id = 900001) <> 1540
     OR (SELECT count(*) FROM current_fide_ratings WHERE id = 900001) <> 1 THEN
    RAISE EXCEPTION 'R2 FAIL: current_fide_ratings is not the latest month';
  END IF;

  INSERT INTO national_ratings (id, country, month, rating)
    VALUES (700001, 'MY', v_this, 1200), (700001, 'MY', v_next, 1250);
  IF (SELECT rating FROM current_national_ratings WHERE id = 700001 AND country = 'MY') <> 1250 THEN
    RAISE EXCEPTION 'R2 FAIL: current_national_ratings is not the latest month';
  END IF;

  v_user := test.account('rh-player@test.local', 'Rh', 'Player');
  UPDATE players SET fide_id = 900001, fide_rating_verified = true
   WHERE user_id = v_user
    RETURNING * INTO v_player;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  VALUES (v_player.id, 'MY', 700001, true)
    RETURNING * INTO v_id;
  IF (SELECT standard FROM current_fide_rating(v_player)) <> 1540
     OR (SELECT count(*) FROM current_fide_rating(v_player)) <> 1
     OR (SELECT rating FROM current_national_rating(v_id)) <> 1250 THEN
    RAISE EXCEPTION 'R2 FAIL: the computed relationships are not the latest month';
  END IF;
  UPDATE players SET fide_id = NULL, fide_rating_verified = false
   WHERE id = v_player.id
    RETURNING * INTO v_player;
  UPDATE player_national_rating_ids SET country = 'SG' WHERE player_id = v_player.id RETURNING * INTO v_id;
  IF EXISTS (SELECT 1 FROM current_fide_rating(v_player)) OR EXISTS (SELECT 1 FROM current_national_rating(v_id)) THEN
    RAISE EXCEPTION 'R2 FAIL: a profile with no FIDE id, or the same number in another country, has a rating';
  END IF;
  RAISE NOTICE 'R2 PASS — the views and computed relationships give the latest month';

  -- ===== R3: CHECKs ==========================================================
  PERFORM pg_temp.expect_check('R3 zero FIDE id', 'chk_fide_players_id_positive',
    'INSERT INTO fide_players (id, name) VALUES (0, ''Zero'')');
  PERFORM pg_temp.expect_check('R3 lowercase federation', 'chk_fide_players_federation_format',
    'UPDATE fide_players SET federation = ''mas'' WHERE id = 900001');
  UPDATE fide_players SET federation = 'FID' WHERE id = 900001;
  BEGIN
    INSERT INTO fide_ratings (id, month) VALUES (900003, v_this);
    RAISE EXCEPTION 'R3 FAIL: a rating was stored for a FIDE id with no fide_players row';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  PERFORM pg_temp.expect_check('R3 mid-month', 'chk_fide_ratings_month_first_day',
    format('INSERT INTO fide_ratings (id, month) VALUES (900002, %L)', v_this + 3));
  PERFORM pg_temp.expect_check('R3 zero FIDE rating', 'chk_fide_ratings_positive',
    format('INSERT INTO fide_ratings (id, month, blitz) VALUES (900002, %L, 0)', v_this));
  PERFORM pg_temp.expect_check('R3 zero national rating id', 'chk_national_players_id_positive',
    'INSERT INTO national_players (id, country, name) VALUES (0, ''MY'', ''Zero'')');
  BEGIN
    INSERT INTO national_ratings (id, country, month) VALUES (700003, 'MY', v_this);
    RAISE EXCEPTION 'R3 FAIL: a rating was stored for a national rating id with no national_players row';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  PERFORM pg_temp.expect_check('R3 national mid-month', 'chk_national_ratings_month_first_day',
    format('INSERT INTO national_ratings (id, country, month) VALUES (700002, ''MY'', %L)', v_this + 3));
  PERFORM pg_temp.expect_check('R3 zero national rating', 'chk_national_ratings_positive',
    format('INSERT INTO national_ratings (id, country, month, rating) VALUES (700002, ''MY'', %L, 0)', v_this));
  RAISE NOTICE 'R3 PASS — ids and ratings positive, month on its first day, FIDE id known';

  -- ===== R4: public to read, no client writes ===============================
  IF NOT has_table_privilege('anon', 'fide_ratings', 'SELECT')
     OR NOT has_table_privilege('anon', 'current_fide_ratings', 'SELECT')
     OR NOT has_table_privilege('anon', 'national_ratings', 'SELECT')
     OR NOT has_table_privilege('anon', 'current_national_ratings', 'SELECT') THEN
    RAISE EXCEPTION 'R4 FAIL: anon cannot read the ratings';
  END IF;
  IF has_table_privilege('authenticated', 'fide_ratings', 'INSERT')
     OR has_table_privilege('authenticated', 'national_ratings', 'UPDATE') THEN
    RAISE EXCEPTION 'R4 FAIL: a client can write ratings';
  END IF;
  SET LOCAL ROLE anon;
  IF (SELECT count(*) FROM current_fide_ratings WHERE id = 900001) <> 1 THEN
    RAISE EXCEPTION 'R4 FAIL: RLS hides ratings from anon';
  END IF;
  RESET ROLE;
  RAISE NOTICE 'R4 PASS — anyone reads ratings, no client writes them';

  -- ===== R5: the columns left players ===============================
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'players'::regclass AND NOT attisdropped
      AND attname IN ('fide_standard_rating', 'fide_rapid_rating', 'fide_blitz_rating', 'title', 'national_rating',
                      'fide_name_verified', 'fide_verified_name', 'fide_rating_synced_at', 'mcf_id',
                      'national_rating_id', 'national_rating_country', 'national_rating_verified')
  ) THEN
    RAISE EXCEPTION 'R5 FAIL: players still has rating columns';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ILIKE '%mcf%')
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname ILIKE '%mcf%')
     OR EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND (table_name ILIKE '%mcf%' OR column_name ILIKE '%mcf%')) THEN
    RAISE EXCEPTION 'R5 FAIL: a function, policy, table or column is named after one federation';
  END IF;
  RAISE NOTICE 'R5 PASS — players keeps only the FIDE id';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
