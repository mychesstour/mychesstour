-- =============================================================================
-- Regression test: national ids the federation hasn't listed yet (#1192).
--
-- Covers:
--   N1  an unlisted id can be saved unverified, by two players at once; an id
--       that isn't positive can't, and nothing can be verified without an id
--   N2  verifying marks a listed id; of two players with the same id, the one
--       added first gets it
--   N3  an id is left alone when it isn't listed, another player has verified
--       it, or it changed since the app read it
--   N4  an unverified id has no rating, even when the id is listed
--   N5  a rating record can be deleted by hand, and its ratings go with it
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user_a uuid := test.account('unverified-a@test.local', 'Unverified', 'One');
  v_user_b uuid := test.account('unverified-b@test.local', 'Unverified', 'Two');
  v_a      uuid;
  v_b      uuid;
  v_count  integer;
BEGIN
  v_a := test.player_of(v_user_a);
  v_b := test.player_of(v_user_b);
  UPDATE players SET created_at = now() - interval '1 day' WHERE id = v_a;

  -- ===== N1 =================================================================
  UPDATE players SET national_rating_id = 920000001, national_rating_country = 'MY'
  WHERE id IN (v_a, v_b);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 2 OR EXISTS (SELECT 1 FROM players WHERE id IN (v_a, v_b) AND national_rating_verified) THEN
    RAISE EXCEPTION 'N1 FAIL: the unlisted id was not saved unverified by both';
  END IF;
  BEGIN
    UPDATE players SET national_rating_id = 0 WHERE id = v_a;
    RAISE EXCEPTION 'N1 FAIL: id 0 was saved';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE players SET national_rating_id = NULL, national_rating_country = NULL,
                       national_rating_verified = true WHERE id = v_a;
    RAISE EXCEPTION 'N1 FAIL: no id was verified';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'N1 PASS — unlisted ids are saved unverified';

  -- ===== N3, unlisted =======================================================
  IF verify_national_ids('MY', jsonb_build_array(
       jsonb_build_object('player_id', v_a, 'id', 920000001))) <> 0 THEN
    RAISE EXCEPTION 'N3 FAIL: an unlisted id was verified';
  END IF;

  -- ===== N2, N4 =============================================================
  INSERT INTO national_players (id, country, name)
  VALUES (920000001, 'MY', 'UNVERIFIED ONE'), (920000002, 'MY', 'UNVERIFIED TWO');
  INSERT INTO national_ratings (id, country, month, rating)
  VALUES (920000001, 'MY', date_trunc('month', current_date::timestamp)::date, 1650);
  IF EXISTS (SELECT 1 FROM players p, current_mcf_rating(p) WHERE p.id = v_a) THEN
    RAISE EXCEPTION 'N4 FAIL: an unverified id has a rating';
  END IF;
  IF verify_national_ids('MY', jsonb_build_array(
       jsonb_build_object('player_id', v_b, 'id', 920000001),
       jsonb_build_object('player_id', v_a, 'id', 920000001))) <> 1 THEN
    RAISE EXCEPTION 'N2 FAIL: not exactly one id was verified';
  END IF;
  IF NOT (SELECT national_rating_verified FROM players WHERE id = v_a) THEN
    RAISE EXCEPTION 'N2 FAIL: the first player''s id was not the one verified';
  END IF;
  RAISE NOTICE 'N2 PASS — a listed id is verified, for the player added first';
  IF (SELECT r.rating FROM players p, current_mcf_rating(p) r WHERE p.id = v_a) IS DISTINCT FROM 1650
     OR EXISTS (SELECT 1 FROM players p, current_mcf_rating(p) WHERE p.id = v_b) THEN
    RAISE EXCEPTION 'N4 FAIL: the rating does not follow the verified id';
  END IF;
  RAISE NOTICE 'N4 PASS — only a verified id has a rating';

  -- ===== N3 =================================================================
  IF verify_national_ids('MY', jsonb_build_array(
       jsonb_build_object('player_id', v_b, 'id', 920000001),
       jsonb_build_object('player_id', v_b, 'id', 920000002))) <> 0 THEN
    RAISE EXCEPTION 'N3 FAIL: a taken or changed id was counted';
  END IF;
  IF (SELECT national_rating_verified FROM players WHERE id = v_b) THEN
    RAISE EXCEPTION 'N3 FAIL: a taken or changed id was verified';
  END IF;
  RAISE NOTICE 'N3 PASS — other ids are left alone';

  -- ===== N5 =================================================================
  DELETE FROM national_players WHERE id = 920000001 AND country = 'MY';
  IF EXISTS (SELECT 1 FROM national_ratings WHERE id = 920000001 AND country = 'MY') THEN
    RAISE EXCEPTION 'N5 FAIL: ratings outlived their deleted record';
  END IF;
  RAISE NOTICE 'N5 PASS — a rating record can be deleted by hand';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
