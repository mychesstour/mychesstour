-- =============================================================================
-- DB regression test for count_taken_seats (#1112): the one definition of a
-- taken seat, shared by the capacity guard and the capacity floor.
--   T1  a confirmed registration takes a seat; so does one whose current line
--       is on a pending attempt still inside its due_at
--   T2  a hold past its due_at, a player a retry dropped (cancelled,
--       checkout_superseded) and a withdrawn player take none
--   T3  p_exclude_registration_id leaves one registration out
--   T4  a full tournament refuses a new cart, and a lapsed hold frees its
--       seat for the next one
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

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_fee integer) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'pm-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', p_fee);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.checkout(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT start_checkout(p_payer, p_t,
    (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(p_players) p));
$$;

-- Moves an attempt's hold into the past, as if it was started 20 minutes ago.
CREATE FUNCTION pg_temp.lapse(p_attempt uuid) RETURNS void
LANGUAGE sql AS $$
  UPDATE checkout_attempts
  SET created_at = now() - interval '20 minutes', due_at = now() - interval '10 minutes'
  WHERE id = p_attempt;
$$;

-- A payer with a dependent: returns the payer's user id; the payer's own
-- player and the dependent are test.player_of(payer) and the dependent query.
CREATE FUNCTION pg_temp.family(p_email text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_dep  uuid;
BEGIN
  PERFORM test.account(p_email, split_part(p_email, '@', 1), 'PM', v_user);
  v_dep := test.dependent('Kid', split_part(p_email, '@', 1), (current_date - interval '10 years')::date);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
  VALUES (v_user, v_dep, 'parent', 'minor');
  RETURN v_user;
END $$;

CREATE FUNCTION pg_temp.dependent_of(p_user uuid) RETURNS uuid
LANGUAGE sql AS $$
  SELECT dependent_player_id FROM guardianships WHERE guardian_user_id = p_user LIMIT 1;
$$;

DO $$
DECLARE
  v_org     uuid := test.organization('TS ORG');
  v_a       uuid;
  v_b       uuid;
  v_c       uuid;
  v_t       uuid;
  v_res_a   jsonb;
  v_res_b   jsonb;
  v_res_c   jsonb;
  v_reg     uuid;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_a := pg_temp.family('ts-a@test.local');
  v_b := pg_temp.family('ts-b@test.local');
  v_c := pg_temp.family('ts-c@test.local');
  v_t := pg_temp.tournament(v_org, 'TS OPEN', 3000);

  -- ===== T1: confirmed and live holds =====================================
  v_res_a := pg_temp.checkout(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  PERFORM settle_checkout_attempt((v_res_a->>'checkout_attempt_id')::uuid, true, 6000, 'fpx_b2c');
  v_res_b := pg_temp.checkout(v_b, v_t, test.player_of(v_b));
  IF count_taken_seats(v_t) <> 3 THEN
    RAISE EXCEPTION 'T1 FAIL: two confirmed and one live hold should take 3 seats, got %', count_taken_seats(v_t);
  END IF;
  RAISE NOTICE 'T1 PASS — confirmed registrations and live holds take seats';

  -- ===== T2: what takes none ==============================================
  PERFORM pg_temp.lapse((v_res_b->>'checkout_attempt_id')::uuid);
  IF count_taken_seats(v_t) <> 2 THEN
    RAISE EXCEPTION 'T2 FAIL: a lapsed hold should take no seat, got %', count_taken_seats(v_t);
  END IF;
  v_res_c := pg_temp.checkout(v_c, v_t, test.player_of(v_c), pg_temp.dependent_of(v_c));
  IF count_taken_seats(v_t) <> 4 THEN
    RAISE EXCEPTION 'T2 FAIL: a two-player hold should bring it to 4, got %', count_taken_seats(v_t);
  END IF;
  v_res_c := pg_temp.checkout(v_c, v_t, pg_temp.dependent_of(v_c));
  IF count_taken_seats(v_t) <> 3 THEN
    RAISE EXCEPTION 'T2 FAIL: a retry that drops a player frees their seat: expected 3, got %',
      count_taken_seats(v_t);
  END IF;
  UPDATE registrations SET status = 'withdrawn', cancelled_at = now()
  WHERE player_id = test.player_of(v_a) AND tournament_id = v_t;
  IF count_taken_seats(v_t) <> 2 THEN
    RAISE EXCEPTION 'T2 FAIL: a withdrawn registration should free its seat, got %', count_taken_seats(v_t);
  END IF;
  RAISE NOTICE 'T2 PASS — lapsed holds, superseded attempts and withdrawn players take no seat';

  -- ===== T3: excluding one registration ===================================
  SELECT id INTO v_reg FROM registrations WHERE player_id = pg_temp.dependent_of(v_c) AND tournament_id = v_t;
  IF count_taken_seats(v_t, v_reg) <> 1 THEN
    RAISE EXCEPTION 'T3 FAIL: excluding the live hold should leave 1, got %', count_taken_seats(v_t, v_reg);
  END IF;
  RAISE NOTICE 'T3 PASS — p_exclude_registration_id leaves its registration out';

  -- ===== T4: capacity uses it ==============================================
  v_t := pg_temp.tournament(v_org, 'TS SMALL', 3000);
  UPDATE tournaments SET max_participants = 2 WHERE id = v_t;
  v_res_c := pg_temp.checkout(v_c, v_t, test.player_of(v_c), pg_temp.dependent_of(v_c));
  PERFORM pg_temp.expect_error('T4 full',
    pg_temp.error_of(format('SELECT pg_temp.checkout(%L, %L, %L)', v_b, v_t, test.player_of(v_b))),
    '%Tournament is full (2 / 2 participants)%');
  PERFORM pg_temp.lapse((v_res_c->>'checkout_attempt_id')::uuid);
  PERFORM pg_temp.checkout(v_b, v_t, test.player_of(v_b));
  RAISE NOTICE 'T4 PASS — a full tournament refuses a cart until a hold lapses';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
