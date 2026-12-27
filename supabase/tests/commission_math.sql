-- =============================================================================
-- DB regression test for compute_registration_amounts and the amounts on a
-- checkout's lines (#1112, #851, #856):
--   M1  the player pays the entry fee; the commission is the rate floored to
--       the sen, never under the minimum, and nothing on a free entry; the
--       organizer gets the rest. Decimal rates are exact.
--   M2  a checkout's line is priced with its tournament's fixed terms
--       (tournament_details), the minimum included, and the attempt's total
--       is the sum of its lines
--   M3  chk_payments_net_amount: net is always gross less the commission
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
  v_org    uuid := test.organization('CM ORG');
  v_sports uuid := test.organization('CM SPORTS');
  v_payer  uuid;
  v_t      uuid;
  v_case   record;
  v_got    record;
  v_res    jsonb;
  v_line   payments;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== M1: the arithmetic ===============================================
  FOR v_case IN
    SELECT * FROM (VALUES
      (10000, 7.00, 200,   700),  -- 7% of RM100
      ( 2500, 7.00, 200,   200),  -- 7% is 175 sen: the RM2 minimum applies
      ( 2858, 7.00, 200,   200),  -- 200.06 floors to 200
      ( 2872, 7.00, 200,   201),  -- 201.04 floors to 201
      (    0, 7.00, 200,     0),  -- free: no commission, not the minimum
      ( 2501, 7.50,   0,   187),  -- 187.575 floors to 187
      ( 6000, 4.35,   0,   261),  -- floating point would give 260
      ( 3000, 2.30,   0,    69)   -- and 68 here
    ) AS c(amount, rate, min_cents, fee)
  LOOP
    SELECT * INTO v_got FROM compute_registration_amounts(v_case.amount, v_case.rate, v_case.min_cents);
    IF v_got.platform_fee_cents <> v_case.fee
       OR v_got.gross_amount_cents <> v_case.amount
       OR v_got.net_amount_cents <> v_case.amount - v_case.fee THEN
      RAISE EXCEPTION 'M1 FAIL: % sen at % / min % gave fee % gross % net % (expected fee %)',
        v_case.amount, v_case.rate, v_case.min_cents,
        v_got.platform_fee_cents, v_got.gross_amount_cents, v_got.net_amount_cents, v_case.fee;
    END IF;
  END LOOP;
  RAISE NOTICE 'M1 PASS — the fee is charged as is; commission floored, at least the minimum, nothing when free';

  -- ===== M2: a checkout's line uses the tournament's terms =================
  v_payer := pg_temp.family('cm-payer@test.local');
  v_t := pg_temp.tournament(v_org, 'CM OPEN', 2500);
  IF (SELECT (commission_rate, commission_min_cents) FROM tournament_details WHERE tournament_id = v_t)
     IS DISTINCT FROM (7.00::numeric(5,2), 200) THEN
    RAISE EXCEPTION 'M2 FAIL: expected the standard plan''s 7%% / RM2 terms on the tournament';
  END IF;
  v_res := pg_temp.checkout(v_payer, v_t, test.player_of(v_payer), pg_temp.dependent_of(v_payer));
  FOR v_line IN
    SELECT p.* FROM payments p WHERE p.checkout_attempt_id = (v_res->>'checkout_attempt_id')::uuid
  LOOP
    IF v_line.gross_amount_cents <> 2500 OR v_line.platform_fee_cents <> 200
       OR v_line.net_amount_cents <> 2300 OR v_line.entry_fee_id <> 1 THEN
      RAISE EXCEPTION 'M2 FAIL: line gross % fee % net % (expected 2500 / 200 / 2300)',
        v_line.gross_amount_cents, v_line.platform_fee_cents, v_line.net_amount_cents;
    END IF;
  END LOOP;
  IF (SELECT total_gross_cents FROM checkout_attempts WHERE id = (v_res->>'checkout_attempt_id')::uuid) <> 5000
     OR (v_res->>'total_gross_cents')::integer <> 5000 THEN
    RAISE EXCEPTION 'M2 FAIL: the attempt''s total should be the two lines'' 5000';
  END IF;

  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_sports, 'sports_body');
  v_t := pg_temp.tournament(v_sports, 'CM SPORTS BODY', 10000);
  v_res := pg_temp.checkout(v_payer, v_t, test.player_of(v_payer));
  SELECT p.* INTO v_line FROM payments p WHERE p.checkout_attempt_id = (v_res->>'checkout_attempt_id')::uuid;
  IF v_line.platform_fee_cents <> 500 OR v_line.net_amount_cents <> 9500 THEN
    RAISE EXCEPTION 'M2 FAIL: a sports body''s RM100 entry took fee % net % (expected 500 / 9500)',
      v_line.platform_fee_cents, v_line.net_amount_cents;
  END IF;
  RAISE NOTICE 'M2 PASS — each line takes its tournament''s rate and minimum; the attempt totals its lines';

  -- ===== M3: net = gross - commission ======================================
  PERFORM pg_temp.expect_error('M3',
    pg_temp.error_of(format('UPDATE payments SET net_amount_cents = net_amount_cents + 1 WHERE id = %s', v_line.id)),
    '23514%chk_payments_net_amount%');
  RAISE NOTICE 'M3 PASS — a line whose net isn''t gross less commission is refused';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
