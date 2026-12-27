-- =============================================================================
-- Regression test: importing a national rating list (#1007).
--
-- Covers:
--   I1  an import stores the players and the month's ratings, an unrated
--       player with no rating
--   I2  the same list again in the same month changes nothing
--   I3  a new rating in the same month replaces the old one; the next month
--       adds a row and keeps the last one
--   I4  a player missing from the list turns inactive and keeps their ratings;
--       back on it, they are active again. Another country's players stay as
--       they were
--   I5  a list with fewer than half of the active players, or none, is refused
--       and changes nothing
--   I6  an imported id can be claimed by a player, and one that wasn't can't
--   I7  removed_national_players takes only a hash, and clients can't read it
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_this   date := date_trunc('month', current_date::timestamp)::date;
  v_next   date := (date_trunc('month', current_date::timestamp) + interval '1 month')::date;
  v_result record;
  v_user   uuid;
  v_player uuid;
  v_list   jsonb := '[
    {"id": 910000001, "name": "IMPORT ONE", "rating": 1500},
    {"id": 910000002, "name": "IMPORT TWO", "rating": null},
    {"id": 910000003, "name": "IMPORT THREE", "rating": 1700}
  ]';
BEGIN
  -- The seed's claims go first: players points at national_players with RESTRICT.
  UPDATE players SET national_rating_id = NULL, national_rating_country = NULL;
  DELETE FROM national_players;
  INSERT INTO national_players (id, country, name) VALUES (910000001, 'SG', 'Elsewhere');

  -- ===== I1 =================================================================
  SELECT * INTO v_result FROM import_national_ratings('MY', v_this, v_list);
  IF (v_result.listed, v_result.added, v_result.rated, v_result.dropped) IS DISTINCT FROM (3, 3, 3, 0) THEN
    RAISE EXCEPTION 'I1 FAIL: %', v_result;
  END IF;
  IF (SELECT rating FROM current_national_ratings WHERE id = 910000001 AND country = 'MY') <> 1500
     OR (SELECT rating FROM current_national_ratings WHERE id = 910000002 AND country = 'MY') IS NOT NULL THEN
    RAISE EXCEPTION 'I1 FAIL: ratings not stored';
  END IF;
  RAISE NOTICE 'I1 PASS — players and ratings stored';

  -- ===== I2 =================================================================
  SELECT * INTO v_result FROM import_national_ratings('MY', v_this, v_list);
  IF (v_result.listed, v_result.added, v_result.rated, v_result.dropped) IS DISTINCT FROM (3, 0, 0, 0) THEN
    RAISE EXCEPTION 'I2 FAIL: %', v_result;
  END IF;
  RAISE NOTICE 'I2 PASS — the same list twice changes nothing';

  -- ===== I3 =================================================================
  PERFORM import_national_ratings('MY', v_this, jsonb_set(v_list, '{0,rating}', '1520'));
  PERFORM import_national_ratings('MY', v_next, jsonb_set(v_list, '{0,rating}', '1540'));
  IF (SELECT array_agg(rating ORDER BY month) FROM national_ratings
      WHERE id = 910000001 AND country = 'MY') <> ARRAY[1520, 1540]::smallint[] THEN
    RAISE EXCEPTION 'I3 FAIL: months not kept apart';
  END IF;
  RAISE NOTICE 'I3 PASS — one row per month, the later import winning';

  -- ===== I4 =================================================================
  SELECT * INTO v_result FROM import_national_ratings('MY', v_next, v_list - 2);
  IF v_result.dropped <> 1
     OR (SELECT status FROM national_players WHERE id = 910000003 AND country = 'MY') <> 'inactive'
     OR NOT EXISTS (SELECT 1 FROM national_ratings WHERE id = 910000003 AND country = 'MY') THEN
    RAISE EXCEPTION 'I4 FAIL: a missing player is not inactive with their ratings';
  END IF;
  PERFORM import_national_ratings('MY', v_next, v_list);
  IF (SELECT status FROM national_players WHERE id = 910000003 AND country = 'MY') <> 'active' THEN
    RAISE EXCEPTION 'I4 FAIL: a returning player is not active';
  END IF;
  IF (SELECT (name, status) FROM national_players WHERE id = 910000001 AND country = 'SG')
     IS DISTINCT FROM ('Elsewhere'::varchar, 'active'::player_status) THEN
    RAISE EXCEPTION 'I4 FAIL: another country was touched';
  END IF;
  RAISE NOTICE 'I4 PASS — status follows the newest list';

  -- ===== I5 =================================================================
  BEGIN
    PERFORM import_national_ratings('MY', v_next, v_list - 2 - 1);
    RAISE EXCEPTION 'I5 FAIL: a broken list was imported';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'LIST_TOO_SMALL:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM import_national_ratings('ID', v_next, '[]');
    RAISE EXCEPTION 'I5 FAIL: an empty list was imported';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'LIST_TOO_SMALL:%' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM national_players WHERE country = 'MY' AND status = 'inactive') THEN
    RAISE EXCEPTION 'I5 FAIL: a refused list changed something';
  END IF;
  RAISE NOTICE 'I5 PASS — a broken list is refused whole';

  -- ===== I6 =================================================================
  v_user := test.account('import-claim@test.local', 'Import', 'One');
  v_player := test.player_of(v_user);
  UPDATE players SET national_rating_id = 910000001, national_rating_country = 'MY' WHERE id = v_player;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'I6 FAIL: no player to claim the id';
  END IF;
  BEGIN
    UPDATE players SET national_rating_id = 910000009 WHERE id = v_player;
    RAISE EXCEPTION 'I6 FAIL: an id that was not imported was claimed';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'I6 PASS — only imported ids can be claimed';

  -- ===== I7 =================================================================
  INSERT INTO removed_national_players (country, id_hash) VALUES ('MY', repeat('ab', 32));
  BEGIN
    INSERT INTO removed_national_players (country, id_hash) VALUES ('MY', '910000001');
    RAISE EXCEPTION 'I7 FAIL: a bare id was stored';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF has_table_privilege('anon', 'removed_national_players', 'SELECT')
     OR has_table_privilege('authenticated', 'removed_national_players', 'SELECT') THEN
    RAISE EXCEPTION 'I7 FAIL: a client can read the removed players';
  END IF;
  RAISE NOTICE 'I7 PASS — removed players are hashes only the server reads';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
