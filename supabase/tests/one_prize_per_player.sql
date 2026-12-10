-- =============================================================================
-- DB regression test for one prize per player per tournament (#901,
-- 20261220090000_one_prize_per_player.sql):
--   * prize_awards: a second live award for one player is refused, for the
--     same prize or another; a rejected (withdrawn) one frees the player
--   * across the two sources of winners: a tournament_winners row refuses a
--     live award for that player, and a live award refuses a tournament_winners
--     row, whichever is entered first
--   * a direct insert is refused too, not only the functions' path
--   * another tournament is unaffected
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- Prizes: platform-distributed, Open 1st RM300, Open 2nd RM100, Open 3rd a
-- trophy (no money), special "Best Junior" (no money). The pool is funded with
-- RM400.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_tournament(p_org uuid, p_owner uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_t     uuid;
  v_fund  uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format, time_control, entry_fees, prizes, max_participants, status
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    v_today - 2, v_today - 1, (v_today - 2)::timestamptz - interval '1 day',
    '{"type":"classical","rounds":9,"system":"swiss"}',
    '{"base_minutes":90,"increment_seconds":30}',
    '{"standard": {"amount_cents": 10000}}',
    '{"categories": [{"name": "Open", "funding": {"source": "sponsor", "funder_name": "Acme"},
       "entries": [{"place": "1st", "amount_cents": 30000},
                   {"place": "2nd", "amount_cents": 10000},
                   {"place": "3rd", "amount_cents": 0}]}],
      "special": [{"name": "Best Junior", "amount_cents": 0}],
      "distribution": "platform"}',
    100, 'published'
  ) RETURNING id INTO v_t;

  INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_transaction_id, created_by)
    VALUES (v_t, 'Acme', 'acme@sponsor.test', 40000, 'oppp_' || v_t, p_owner) RETURNING id INTO v_fund;
  PERFORM settle_prize_funding(v_fund, true, 40000, NULL);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.register_paid(p_player uuid, p_t uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb;
BEGIN
  v_res := create_registration_with_payment(p_player, p_t, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
END $$;

-- Runs a statement and returns the error it raised, or NULL if it didn't.
CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.expect_duplicate(p_label text, p_err text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE '23505%' THEN
    RAISE EXCEPTION '% FAIL: expected 23505, got %', p_label, COALESCE(p_err, 'no error');
  END IF;
END $$;

CREATE FUNCTION pg_temp.award(p_t uuid, p_user uuid, p_category text, p_place text, p_cents integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.error_of(format(
    'SELECT enter_prize_award(%L, %L, %L, %L, %s, NULL)', p_t, p_user, p_category, p_place, p_cents));
$$;

CREATE FUNCTION pg_temp.record(p_t uuid, p_category text, p_place text, p_user uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.error_of(format(
    'SELECT record_tournament_winner(%L, %L, %L, %L, NULL)', p_t, p_category, p_place, p_user));
$$;

DO $$
DECLARE
  v_owner_role integer;
  v_org    uuid;
  v_owner  uuid;
  v_p      uuid[];
  v_t      uuid;
  v_other  uuid;
  v_award  uuid;
  v_count  integer;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';

  INSERT INTO users (email, first_name, last_name) VALUES ('oppp-owner@test.local', 'O', 'T') RETURNING id INTO v_owner;
  WITH ins AS (
    INSERT INTO users (email, first_name, last_name)
    SELECT format('oppp-player-%s@test.local', i), 'P' || i, 'T' FROM generate_series(1, 4) i
    RETURNING id
  )
  SELECT count(*) INTO v_count FROM ins;
  SELECT array_agg(id ORDER BY email) INTO v_p FROM users WHERE email LIKE 'oppp-player-%@test.local';

  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status)
    VALUES ('OPPP ORG', 'oppp-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved')
    RETURNING id INTO v_org;
  INSERT INTO organization_memberships (organization_id, user_id, role_id)
    VALUES (v_org, v_owner, v_owner_role);

  v_t     := pg_temp.make_tournament(v_org, v_owner, 'OPPP MAIN');
  v_other := pg_temp.make_tournament(v_org, v_owner, 'OPPP OTHER');
  FOR i IN 1..4 LOOP
    PERFORM pg_temp.register_paid(v_p[i], v_t);
  END LOOP;
  PERFORM pg_temp.register_paid(v_p[1], v_other);

  -- ===== A1: prize_awards alone ============================================
  -- RM100 of Open 1st leaves room under the declared amount, so a second award
  -- to P1 is refused for being a second prize, not for exceeding the prize.
  v_award := enter_prize_award(v_t, v_p[1], 'Open', '1st', 10000, v_owner);
  PERFORM pg_temp.expect_duplicate('A1 same prize', pg_temp.award(v_t, v_p[1], 'Open', '1st', 10000));
  PERFORM pg_temp.expect_duplicate('A1 another prize', pg_temp.award(v_t, v_p[1], 'Open', '2nd', 10000));
  RAISE NOTICE 'A1 PASS — a player holds one live prize award';

  -- ===== X1: a live award blocks a recorded result =========================
  PERFORM pg_temp.expect_duplicate('X1 trophy place', pg_temp.record(v_t, 'Open', '3rd', v_p[1]));
  PERFORM pg_temp.expect_duplicate('X1 special prize', pg_temp.record(v_t, 'Best Junior', NULL, v_p[1]));
  RAISE NOTICE 'X1 PASS — an award holder can''t also be recorded as a winner';

  -- ===== X2: a recorded result blocks an award =============================
  PERFORM record_tournament_winner(v_t, 'Open', '3rd', v_p[2], v_owner);
  PERFORM pg_temp.expect_duplicate('X2 money prize', pg_temp.award(v_t, v_p[2], 'Open', '2nd', 10000));
  PERFORM pg_temp.expect_duplicate('X2 second result', pg_temp.record(v_t, 'Best Junior', NULL, v_p[2]));
  RAISE NOTICE 'X2 PASS — a recorded winner can''t also be awarded a money prize';

  -- ===== W1: a withdrawn award frees the player ============================
  PERFORM withdraw_prize_award(v_t, v_award, v_owner);
  PERFORM record_tournament_winner(v_t, 'Best Junior', NULL, v_p[1], v_owner);
  PERFORM pg_temp.expect_duplicate('W1 after the result', pg_temp.award(v_t, v_p[1], 'Open', '1st', 10000));
  RAISE NOTICE 'W1 PASS — once the award is withdrawn the player can win another prize';

  -- ===== D1: direct inserts ================================================
  PERFORM pg_temp.expect_duplicate('D1 winners row', pg_temp.error_of(format(
    $q$INSERT INTO tournament_winners (tournament_id, category, place, user_id) VALUES (%L, 'Open', '3rd', %L)$q$,
    v_t, v_p[1])));
  PERFORM pg_temp.expect_duplicate('D1 award row', pg_temp.error_of(format(
    $q$INSERT INTO prize_awards (tournament_id, organization_id, user_id, category, place, amount_cents)
       VALUES (%L, %L, %L, 'Open', '2nd', 10000)$q$,
    v_t, v_org, v_p[2])));
  RAISE NOTICE 'D1 PASS — a direct insert is held to the same rule';

  -- ===== T1: other players and other tournaments ===========================
  PERFORM enter_prize_award(v_t, v_p[3], 'Open', '1st', 20000, v_owner);
  PERFORM record_tournament_winner(v_t, 'Open', '3rd', v_p[4], v_owner);
  PERFORM enter_prize_award(v_other, v_p[1], 'Open', '1st', 30000, v_owner);

  SELECT count(*) INTO v_count FROM tournament_winners WHERE tournament_id = v_t;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'T1 FAIL: expected 3 recorded winners, found %', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM prize_awards
    WHERE tournament_id = v_t AND approval <> 'rejected' AND status <> 'failed';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'T1 FAIL: expected 1 live award, found %', v_count;
  END IF;
  RAISE NOTICE 'T1 PASS — ties, other players and other tournaments are unaffected';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
