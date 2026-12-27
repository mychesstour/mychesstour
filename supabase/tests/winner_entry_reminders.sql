-- =============================================================================
-- DB regression test for winner_entry_reminders (#1120):
--   W1 nothing is due on the last day of play itself
--   W2 'first' is claimed once the last day of play is over, once
--   W3 'second' is claimed once the venue day the first went out on is over,
--      once; there is no third
--   W4 a tournament no longer awaiting winners gets nothing: every prize
--      won, no prizes declared, or the results final
--   W6 with some winners entered, both reminders still go out while a prize
--      has none and a player could still win it; winners_missing counts the
--      prizes, capped by those players
--   W5 clients can't read the table or call the function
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

CREATE FUNCTION pg_temp.played(p_org uuid, p_owner uuid, p_payer uuid, p_name text, p_ended_days_ago integer, p_prizes boolean, p_places integer DEFAULT 1, p_second uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t     uuid := pg_temp.tournament(p_org, p_name, 0);
  v_today date;
BEGIN
  IF p_prizes THEN
    PERFORM replace_tournament_prizes(v_t, p_owner, jsonb_build_array(jsonb_build_object('name', 'Open', 'prizes',
      (SELECT jsonb_agg(jsonb_build_object('placement', n, 'cash_cents', 10000)) FROM generate_series(1, p_places) n))));
  END IF;
  PERFORM settle_checkout_attempt((pg_temp.checkout(p_payer, v_t, test.player_of(p_payer))->>'checkout_attempt_id')::uuid, true, 0);
  IF p_second IS NOT NULL THEN
    PERFORM settle_checkout_attempt((pg_temp.checkout(p_second, v_t, test.player_of(p_second))->>'checkout_attempt_id')::uuid, true, 0);
  END IF;
  SELECT (now() AT TIME ZONE timezone)::date INTO v_today FROM tournaments WHERE id = v_t;
  PERFORM set_config('app.reschedule_tournament_id', v_t::text, true);
  UPDATE tournaments
  SET start_date = v_today - p_ended_days_ago - 1, end_date = v_today - p_ended_days_ago,
      registration_deadline = (v_today - p_ended_days_ago - 2)::timestamptz,
      registration_closed_at = (v_today - p_ended_days_ago - 2)::timestamptz,
      published_at = (v_today - p_ended_days_ago - 3)::timestamptz
  WHERE id = v_t;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.claimed() RETURNS text[]
LANGUAGE sql AS $$
  SELECT coalesce(array_agg(name || ':' || stage ORDER BY name), '{}') FROM claim_winner_entry_reminders();
$$;

CREATE FUNCTION pg_temp.venue_midnight(p_t uuid) RETURNS timestamptz
LANGUAGE sql AS $$
  SELECT ((now() AT TIME ZONE timezone)::date)::timestamp AT TIME ZONE timezone FROM tournaments WHERE id = p_t;
$$;

DO $$
DECLARE
  v_owner  uuid := test.account('wr-owner@test.local', 'Wr', 'Owner');
  v_org    uuid := test.organization('WR ORG');
  v_payer  uuid := test.account('wr-payer@test.local', 'Wr', 'Payer');
  v_today  uuid;
  v_ended  uuid;
  v_won    uuid;
  v_bare   uuid;
  v_final  uuid;
  v_got    text[];
  v_part   uuid;
  v_few    uuid;
  v_other  uuid := test.account('wr-other@test.local', 'Wr', 'Other');
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  PERFORM test.grant(v_owner, 'owner', v_org);
  DELETE FROM winner_entry_reminders;
  v_today := pg_temp.played(v_org, v_owner, v_payer, 'WR TODAY', 0, true);
  v_ended := pg_temp.played(v_org, v_owner, v_payer, 'WR ENDED', 1, true);
  v_won   := pg_temp.played(v_org, v_owner, v_payer, 'WR WON', 1, true);
  v_bare  := pg_temp.played(v_org, v_owner, v_payer, 'WR BARE', 1, false);
  v_final := pg_temp.played(v_org, v_owner, v_payer, 'WR FINAL', 3, true);
  UPDATE tournament_prizes SET winner = test.player_of(v_payer), winner_entered_by = v_owner, winner_entered_at = now()
  WHERE tournament_id = v_won;

  IF (SELECT array_agg(name ORDER BY name) FROM tournaments_awaiting_winners(v_org))
     IS DISTINCT FROM ARRAY['WR ENDED', 'WR TODAY'] THEN
    RAISE EXCEPTION 'W4 FAIL: awaiting winners should be WR ENDED and WR TODAY, got %',
      (SELECT array_agg(name ORDER BY name) FROM tournaments_awaiting_winners(v_org));
  END IF;

  -- ===== W1 + W2 + W4: the first reminder ===================================
  v_got := (SELECT array_agg(x) FROM unnest(pg_temp.claimed()) x WHERE x LIKE 'WR %');
  IF v_got IS DISTINCT FROM ARRAY['WR ENDED:first'] THEN
    RAISE EXCEPTION 'W2 FAIL: only the tournament that ended yesterday should get its first reminder, got %', v_got;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(pg_temp.claimed()) x WHERE x LIKE 'WR %') THEN
    RAISE EXCEPTION 'W2 FAIL: a rerun on the same day should claim nothing';
  END IF;
  RAISE NOTICE 'W1 PASS — nothing is due on the last day of play';
  RAISE NOTICE 'W2 PASS — the first reminder goes out once the last day is over, once';
  RAISE NOTICE 'W4 PASS — no reminder once every prize is won, with no prizes, or once results are final';

  -- ===== W3: the second, one venue day later ================================
  UPDATE winner_entry_reminders SET sent_at = pg_temp.venue_midnight(v_ended)
  WHERE tournament_id = v_ended AND stage = 'first';
  IF EXISTS (SELECT 1 FROM unnest(pg_temp.claimed()) x WHERE x LIKE 'WR %') THEN
    RAISE EXCEPTION 'W3 FAIL: a first reminder sent at today''s venue midnight is today''s; no second yet';
  END IF;
  UPDATE winner_entry_reminders SET sent_at = pg_temp.venue_midnight(v_ended) - interval '1 second'
  WHERE tournament_id = v_ended AND stage = 'first';
  v_got := (SELECT array_agg(x) FROM unnest(pg_temp.claimed()) x WHERE x LIKE 'WR %');
  IF v_got IS DISTINCT FROM ARRAY['WR ENDED:second'] THEN
    RAISE EXCEPTION 'W3 FAIL: the second reminder should follow a first sent on an earlier venue day, got %', v_got;
  END IF;
  UPDATE winner_entry_reminders SET sent_at = sent_at - interval '2 days' WHERE tournament_id = v_ended;
  IF EXISTS (SELECT 1 FROM unnest(pg_temp.claimed()) x WHERE x LIKE 'WR %') THEN
    RAISE EXCEPTION 'W3 FAIL: there is no third reminder';
  END IF;
  RAISE NOTICE 'W3 PASS — the second reminder goes out the venue day after the first, once; no third';

  -- ===== W6: some winners entered ===========================================
  v_part := pg_temp.played(v_org, v_owner, v_payer, 'WR PART', 1, true, 3, v_other);
  v_few  := pg_temp.played(v_org, v_owner, v_payer, 'WR SHORT', 1, true, 3);
  IF (SELECT array_agg(name || ':' || winners_missing ORDER BY name) FROM tournaments_awaiting_winners(v_org)
      WHERE tournament_id IN (v_part, v_few))
     IS DISTINCT FROM ARRAY['WR PART:2', 'WR SHORT:1'] THEN
    RAISE EXCEPTION 'W6 FAIL: 3 prizes with 2 players miss 2 winners, with 1 player 1, got %',
      (SELECT array_agg(name || ':' || winners_missing ORDER BY name) FROM tournaments_awaiting_winners(v_org));
  END IF;
  UPDATE tournament_prizes SET winner = test.player_of(v_payer), winner_entered_by = v_owner, winner_entered_at = now()
  WHERE tournament_id IN (v_part, v_few) AND placement = 1;
  IF (SELECT array_agg(name || ':' || stage || ':' || winners_missing ORDER BY name)
      FROM claim_winner_entry_reminders() WHERE tournament_id IN (v_part, v_few))
     IS DISTINCT FROM ARRAY['WR PART:first:1'] THEN
    RAISE EXCEPTION 'W6 FAIL: one winner entered of two possible should still be reminded, and nobody left to win should not';
  END IF;
  UPDATE winner_entry_reminders SET sent_at = pg_temp.venue_midnight(v_part) - interval '1 second'
  WHERE tournament_id = v_part;
  UPDATE tournament_prizes SET winner = test.player_of(v_other), winner_entered_by = v_owner, winner_entered_at = now()
  WHERE tournament_id = v_part AND placement = 2;
  IF EXISTS (SELECT 1 FROM claim_winner_entry_reminders() WHERE tournament_id = v_part) THEN
    RAISE EXCEPTION 'W6 FAIL: no second reminder once every player has a prize';
  END IF;
  UPDATE tournament_prizes SET winner = NULL, winner_entered_by = NULL, winner_entered_at = NULL
  WHERE tournament_id = v_part AND placement = 2;
  IF (SELECT array_agg(stage::text) FROM claim_winner_entry_reminders() WHERE tournament_id = v_part)
     IS DISTINCT FROM ARRAY['second'] THEN
    RAISE EXCEPTION 'W6 FAIL: the second reminder should go out while a winner is missing';
  END IF;
  RAISE NOTICE 'W6 PASS — reminders go on until every prize that can be won has a winner';

  -- ===== W5: clients ========================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  BEGIN
    IF EXISTS (SELECT 1 FROM winner_entry_reminders) THEN
      RESET ROLE; RAISE EXCEPTION 'W5 FAIL: a client read the reminders';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM claim_winner_entry_reminders();
    RESET ROLE; RAISE EXCEPTION 'W5 FAIL: a client called claim_winner_entry_reminders';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'W5 PASS — clients can''t read the table or call the function';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
