-- =============================================================================
-- DB regression test for the organizer-borne 8% commission (#851):
--   * a published tournament taking the 8% in effect, and the commission split columns
--     (tournaments.organizer_commission_pct, payments.organizer/player_commission_cents)
--     being gone
--   * what a registration is charged: the entry fee, with MCT's commission
--     rounded down to the sen and taken from the organizer's net
--   * a tournament published at an older rate charging the entry fee too,
--     with its own rate from the organizer
--   * decimal rates (#856): exact, still rounded down to the sen
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it builds throwaway fixtures and persists NOTHING.
-- A failing assertion RAISEs an exception (and rolls back); on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.new_tournament(p_org uuid, p_name text, p_fee integer) RETURNS uuid
LANGUAGE sql AS $$
  WITH t AS (
    INSERT INTO tournaments (
      organization_id, name, venue_name, venue_state, venue_city,
      start_date, end_date, registration_deadline,
      time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
    ) VALUES (
      p_org, p_name, 'Venue', 'Selangor', 'Address',
      current_date + 30, current_date + 31, now() + interval '20 days',
      'classical', 9, 'swiss',
      90, 30,
      100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
    ) RETURNING id
  ), fee AS (
    INSERT INTO tournament_entry_fees (id, tournament_id, tier, amount_cents)
    SELECT 1, id, 'standard', p_fee FROM t
  )
  SELECT id FROM t;
$$;

DO $$
DECLARE
  v_org    uuid;
  v_user_a uuid;
  v_user_b uuid;
  v_t      uuid;
  v_res    jsonb;
  v_pay    payments;
  v_case   record;
BEGIN
  INSERT INTO organizations (name, entity_type) VALUES ('COMMISSION ORG', 'individual') RETURNING id INTO v_org;
  v_user_a := test.account('commission-a@test.local', 'A', 'T');
  v_user_b := test.account('commission-b@test.local', 'B', 'T');

  -- ===== C1: a published tournament is 8%; the organizer's share is gone ====
  v_t := pg_temp.new_tournament(v_org, 'COMMISSION T1', 10000);
  IF (SELECT commission_rate FROM tournament_details WHERE tournament_id = v_t) <> 8 THEN
    RAISE EXCEPTION 'C1 FAIL: published at a commission_rate of % (expected 8)',
      (SELECT commission_rate FROM tournament_details WHERE tournament_id = v_t);
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tournaments'
      AND column_name = 'organizer_commission_pct'
  ) THEN
    RAISE EXCEPTION 'C1 FAIL: tournaments.organizer_commission_pct still exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payments'
      AND column_name IN ('organizer_commission_cents', 'player_commission_cents')
  ) THEN
    RAISE EXCEPTION 'C1 FAIL: payments still has a commission split column';
  END IF;
  RAISE NOTICE 'C1 PASS — tournaments are published at 8%%, with no commission split to set or record';

  -- ===== C2: the player pays the entry fee; MCT's 8% rounds down ============
  FOR v_case IN
    SELECT * FROM (VALUES
      (10000, 800, 9200),
      (2501,  200, 2301),
      (2200,  176, 2024)
    ) AS c(fee, platform_fee, net)
  LOOP
    v_t := pg_temp.new_tournament(v_org, 'COMMISSION FEE ' || v_case.fee, v_case.fee);
    v_res := test.create_registration_with_payment(test.pid(v_user_a), v_t, 'standard', v_case.fee);
    SELECT * INTO v_pay FROM payments WHERE id = (v_res->>'payment_id')::uuid;
    IF v_pay.gross_amount_cents <> v_case.fee
       OR v_pay.platform_fee_cents <> v_case.platform_fee
       OR v_pay.net_amount_cents <> v_case.net THEN
      RAISE EXCEPTION 'C2 FAIL (fee %): got gross % / fee % / net % (expected % / % / %)',
        v_case.fee, v_pay.gross_amount_cents, v_pay.platform_fee_cents, v_pay.net_amount_cents,
        v_case.fee, v_case.platform_fee, v_case.net;
    END IF;
    PERFORM test.settle_registration_payment(v_pay.id, true, v_case.fee);
    IF (SELECT status FROM registrations WHERE id = v_pay.registration_id) <> 'confirmed' THEN
      RAISE EXCEPTION 'C2 FAIL (fee %): paying the entry fee did not confirm the registration', v_case.fee;
    END IF;
  END LOOP;
  RAISE NOTICE 'C2 PASS — RM100, RM25.01 and RM22.00 charge the entry fee, commission floored to the sen';

  -- ===== C3: an older rate is still taken from the organizer ================
  -- Published at 10%, before the rate came down to 8%. Rows written straight
  -- into the schedule: commission_schedule.sql covers the functions' rules.
  INSERT INTO commission_rates (rate, effective_at) VALUES (10, now());
  v_t := pg_temp.new_tournament(v_org, 'COMMISSION OLD RATE', 10000);
  INSERT INTO commission_rates (rate, effective_at) VALUES (8, now());
  v_res := test.create_registration_with_payment(test.pid(v_user_b), v_t, 'standard', 10000);
  SELECT * INTO v_pay FROM payments WHERE id = (v_res->>'payment_id')::uuid;
  IF v_pay.gross_amount_cents <> 10000 OR v_pay.platform_fee_cents <> 1000
     OR v_pay.net_amount_cents <> 9000 THEN
    RAISE EXCEPTION 'C3 FAIL: got gross % / fee % / net % (expected 10000 / 1000 / 9000)',
      v_pay.gross_amount_cents, v_pay.platform_fee_cents, v_pay.net_amount_cents;
  END IF;
  RAISE NOTICE 'C3 PASS — a 10%% tournament charges the entry fee and takes 10%% from the organizer';

  -- ===== C4: a decimal rate is exact and still rounds down (#856) ===========
  -- 7.5% of 2501 sen is 187.575; floating point would also get cases like
  -- 4.35% of 6000 (261) and 2.3% of 3000 (69) wrong.
  FOR v_case IN
    SELECT * FROM (VALUES
      (2501, 7.5,  187),
      (6000, 4.35, 261),
      (3000, 2.3,  69),
      (10000, 7.25, 725)
    ) AS c(fee, rate, platform_fee)
  LOOP
    IF (SELECT platform_fee_cents FROM compute_registration_amounts(v_case.fee, v_case.rate))
       <> v_case.platform_fee THEN
      RAISE EXCEPTION 'C4 FAIL: % sen at a rate of % gave % (expected %)', v_case.fee, v_case.rate,
        (SELECT platform_fee_cents FROM compute_registration_amounts(v_case.fee, v_case.rate)),
        v_case.platform_fee;
    END IF;
  END LOOP;
  INSERT INTO commission_rates (rate, effective_at) VALUES (7.5, now());
  v_t := pg_temp.new_tournament(v_org, 'COMMISSION DECIMAL', 2501);
  v_res := test.create_registration_with_payment(test.pid(v_user_a), v_t, 'standard', 2501);
  SELECT * INTO v_pay FROM payments WHERE id = (v_res->>'payment_id')::uuid;
  IF v_pay.platform_fee_cents <> 187 OR v_pay.net_amount_cents <> 2314 THEN
    RAISE EXCEPTION 'C4 FAIL: a 7.5%% checkout of 2501 took fee % / net % (expected 187 / 2314)',
      v_pay.platform_fee_cents, v_pay.net_amount_cents;
  END IF;
  RAISE NOTICE 'C4 PASS — 7.5%% of RM25.01 is 187 sen, at checkout too';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
