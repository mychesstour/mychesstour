-- =============================================================================
-- DB regression test: one national rating ID per country (#1247,
-- 0040_player_national_rating_ids_table.sql)
--
--   I1  a player can have a Malaysian and a Singapore ID, but not two from one
--       country; the same number can belong to two players in two countries
--   I2  each ID has the rating of its own country
--   I3  start_checkout checks a rating limit against the rating of the venue's
--       country, in a national-rated tournament and in one nobody rates
--   I4  anyone reads the IDs of a player they can see; a soft-deleted
--       account's are hidden; no client writes them
--   I5  they go with the player
--
-- Verifying an ID is covered by national_rating_verified.sql, one holder per ID
-- by unique_player_ids.sql, and the audit history by audit_logs.sql and
-- audit_account_purge.sql.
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

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_country text, p_national boolean) RETURNS uuid
LANGUAGE sql AS $$
  WITH t AS (
    INSERT INTO tournaments (
      organization_id, name, venue_name, venue_state, venue_city, venue_country,
      start_date, end_date, registration_deadline,
      time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
      is_national_rated, status, slug, published_at, registration_closed_at
    ) VALUES (
      p_org, 'NID ' || p_country || p_national, 'Venue', 'Selangor', 'Shah Alam', p_country,
      current_date + 30, current_date + 31, now() + interval '20 days',
      'classical', 9, 'swiss', 90, 30, 100,
      p_national, 'published', 'nid-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
    ) RETURNING id
  ), f AS (
    INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, max_rating)
    SELECT id, 1, 'rating_based', 5000, 1500 FROM t
  )
  SELECT id FROM t;
$$;

DO $$
DECLARE
  v_month   date := date_trunc('month', current_date)::date;
  v_org     uuid := test.organization('NID ORG');
  v_user    uuid := test.account('nid-a@test.local', 'Ida', 'Two');
  v_other   uuid := test.account('nid-b@test.local', 'Ben', 'Other');
  v_a       uuid := test.player_of(v_user);
  v_b       uuid := test.player_of(v_other);
  v_t       uuid;
  v_ratings text;
  v_rated   boolean;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO national_players (id, country, name)
  VALUES (940000001, 'MY', 'IDA TWO'), (940000001, 'SG', 'BEN OTHER'), (940000002, 'SG', 'IDA TWO');
  INSERT INTO national_ratings (id, country, month, rating)
  VALUES (940000001, 'MY', v_month, 1900), (940000001, 'SG', v_month, 1000), (940000002, 'SG', v_month, 1400);

  -- ===== I1 =================================================================
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  VALUES (v_a, 'MY', 940000001, true), (v_a, 'SG', 940000002, true), (v_b, 'SG', 940000001, true);
  PERFORM pg_temp.expect_error('I1 a second ID from one country', pg_temp.error_of(format(
    'INSERT INTO player_national_rating_ids (player_id, country, national_rating_id) VALUES (%L, ''MY'', 940000009)', v_a)),
    '23505%player_national_rating_ids_pkey%');
  RAISE NOTICE 'I1 PASS — one ID per country, and the same number in two countries';

  -- ===== I2 =================================================================
  SELECT string_agg(n.country || r.rating, ' ' ORDER BY n.country) INTO v_ratings
  FROM player_national_rating_ids n, current_national_rating(n) r WHERE n.player_id = v_a;
  IF v_ratings IS DISTINCT FROM 'MY1900 SG1400' THEN
    RAISE EXCEPTION 'I2 FAIL: got %', v_ratings;
  END IF;
  RAISE NOTICE 'I2 PASS — each ID has its own country''s rating';

  -- ===== I3 =================================================================
  -- Rated 1900 in Malaysia and 1400 in Singapore, for a fee up to 1500.
  FOREACH v_rated IN ARRAY ARRAY[true, false] LOOP
    v_t := pg_temp.tournament(v_org, 'MY', v_rated);
    PERFORM pg_temp.expect_error('I3 1900 in Malaysia', pg_temp.error_of(format(
      'SELECT start_checkout(%L, %L, %L::jsonb)', v_user, v_t,
      jsonb_build_array(jsonb_build_object('player_id', v_a, 'entry_fee_id', 1)))), 'P0001 FEE_NOT_ELIGIBLE%');
    v_t := pg_temp.tournament(v_org, 'SG', v_rated);
    PERFORM start_checkout(v_user, v_t, jsonb_build_array(jsonb_build_object('player_id', v_a, 'entry_fee_id', 1)));
    -- No Thai ID, so unrated there, which a maximum lets through.
    v_t := pg_temp.tournament(v_org, 'TH', v_rated);
    PERFORM start_checkout(v_user, v_t, jsonb_build_array(jsonb_build_object('player_id', v_a, 'entry_fee_id', 1)));
  END LOOP;
  RAISE NOTICE 'I3 PASS — a rating limit uses the venue country''s rating';

  -- ===== I4 =================================================================
  UPDATE users SET deleted_at = now() WHERE id = v_other;
  SET LOCAL ROLE anon;
  IF (SELECT count(*) FROM player_national_rating_ids WHERE player_id = v_a) <> 2
     OR EXISTS (SELECT 1 FROM player_national_rating_ids WHERE player_id = v_b) THEN
    RAISE EXCEPTION 'I4 FAIL: a visitor should see a live player''s IDs, and none of a deleted account';
  END IF;
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.expect_error('I4 a client write', pg_temp.error_of(format(
    'UPDATE player_national_rating_ids SET verified = true WHERE player_id = %L', v_a)), '42501%');
  RESET ROLE;
  RAISE NOTICE 'I4 PASS — public like the player, written by the server only';

  -- ===== I5 =================================================================
  DELETE FROM players WHERE id = v_b;
  IF EXISTS (SELECT 1 FROM player_national_rating_ids WHERE player_id = v_b)
     OR NOT EXISTS (SELECT 1 FROM national_players WHERE id = 940000001 AND country = 'SG') THEN
    RAISE EXCEPTION 'I5 FAIL: the player''s IDs should go, and the federation''s record stay';
  END IF;
  RAISE NOTICE 'I5 PASS — the IDs go with the player';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
