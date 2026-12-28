-- =============================================================================
-- Regression test: FIDE ids FIDE hasn't listed yet (#1193).
--
-- Covers:
--   F1  an unlisted id needs its rows, which can be nameless and empty; two
--       players can save it unverified, and nothing is verified without an id
--   F2  once one player's id is verified, another's can't be
--   F3  an unverified id has no rating, even when the id is listed
-- That an unverified id's title doesn't open a titled-players fee is in
-- checkout.sql (P2).
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user_a uuid := test.account('fide-a@test.local', 'Unlisted', 'One');
  v_user_b uuid := test.account('fide-b@test.local', 'Unlisted', 'Two');
  v_a      uuid;
  v_b      uuid;
  v_month  date := date_trunc('month', current_date::timestamp)::date;
  v_count  integer;
BEGIN
  v_a := test.player_of(v_user_a);
  v_b := test.player_of(v_user_b);

  -- ===== F1 =================================================================
  INSERT INTO fide_players (id) VALUES (920000001);
  INSERT INTO fide_ratings (id, month) VALUES (920000001, v_month);
  UPDATE players SET fide_id = 920000001 WHERE id IN (v_a, v_b);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 2 OR EXISTS (SELECT 1 FROM players WHERE id IN (v_a, v_b) AND fide_rating_verified) THEN
    RAISE EXCEPTION 'F1 FAIL: the unlisted id was not saved unverified by both';
  END IF;
  BEGIN
    INSERT INTO fide_players (id, name) VALUES (920000002, ' ');
    RAISE EXCEPTION 'F1 FAIL: a blank name was saved';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE players SET fide_id = NULL, fide_rating_verified = true WHERE id = v_a;
    RAISE EXCEPTION 'F1 FAIL: no id was verified';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'F1 PASS — unlisted ids are saved unverified';

  -- ===== F3 =================================================================
  UPDATE fide_players SET name = 'One, Unlisted', title = 'FM' WHERE id = 920000001;
  UPDATE fide_ratings SET standard = 2310 WHERE id = 920000001;
  IF EXISTS (SELECT 1 FROM players p, current_fide_rating(p) WHERE p.id = v_a) THEN
    RAISE EXCEPTION 'F3 FAIL: an unverified id has a rating';
  END IF;
  UPDATE players SET fide_rating_verified = true WHERE id = v_a;
  IF (SELECT r.standard FROM players p, current_fide_rating(p) r WHERE p.id = v_a) IS DISTINCT FROM 2310
     OR EXISTS (SELECT 1 FROM players p, current_fide_rating(p) WHERE p.id = v_b) THEN
    RAISE EXCEPTION 'F3 FAIL: the rating does not follow the verified id';
  END IF;
  RAISE NOTICE 'F3 PASS — only a verified id has a rating';

  -- ===== F2 =================================================================
  BEGIN
    UPDATE players SET fide_rating_verified = true WHERE id = v_b;
    RAISE EXCEPTION 'F2 FAIL: two players verified the same id';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'F2 PASS — an id is verified for one player only';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
