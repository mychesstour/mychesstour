-- =============================================================================
-- DB regression test for a refund's line (#1114):
--   L1  a refund names the paid line it returns; left without an amount, it is
--       for that line's whole gross
--   L2  trg_refunds_line refuses a refund of a line whose attempt isn't
--       paid, or of a free line (23514, REFUND_LINE_NOT_PAID)
--   L3  the line must be the refunded registration's (23503), and its refunds
--       never add up to more than was paid (23514, REFUND_EXCEEDS_PAYMENT)
--   L4  RLS: the player (or whoever acts for them) and the organizer's staff
--       with refund.read read it; another player and another organization
--       read nothing; no client writes one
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
  v_org      uuid := test.organization('RL ORG');
  v_other    uuid := test.organization('RL OTHER');
  v_owner    uuid := test.account('rl-owner@test.local', 'O', 'R');
  v_outsider uuid := test.account('rl-outsider@test.local', 'X', 'R');
  v_a        uuid;
  v_b        uuid;
  v_t        uuid;
  v_res      jsonb;
  v_pending  jsonb;
  v_line_a   bigint;
  v_line_kid bigint;
  v_reg_a    uuid;
  v_reg_kid  uuid;
  v_refund   integer;
  v_err      text;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_outsider, 'owner', v_other);
  v_a := pg_temp.family('rl-a@test.local');
  v_b := pg_temp.family('rl-b@test.local');
  v_t := pg_temp.tournament(v_org, 'RL OPEN', 4500);

  v_res := pg_temp.checkout(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, 9000, 'fpx_b2c');
  v_reg_a   := (v_res->'items'->0->>'registration_id')::uuid;
  v_reg_kid := (v_res->'items'->1->>'registration_id')::uuid;
  SELECT current_payment_id INTO v_line_a FROM registrations WHERE id = v_reg_a;
  SELECT current_payment_id INTO v_line_kid FROM registrations WHERE id = v_reg_kid;

  -- ===== L1: pinned to its line =============================================
  INSERT INTO refunds (registration_id, payment_id, reason)
  VALUES (v_reg_a, v_line_a, 'tournament_cancelled') RETURNING id INTO v_refund;
  IF (SELECT amount_cents FROM refunds WHERE id = v_refund) <> 4500 THEN
    RAISE EXCEPTION 'L1 FAIL: the refund''s amount should be its line''s 4500';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'refunds'
             AND column_name IN ('requested_at', 'status')) THEN
    RAISE EXCEPTION 'L1 FAIL: refunds should carry no requested_at or status of its own';
  END IF;
  RAISE NOTICE 'L1 PASS — a refund returns its paid line''s gross';

  -- ===== L2: only a paid line with an amount ================================
  v_pending := pg_temp.checkout(v_b, v_t, test.player_of(v_b));
  PERFORM pg_temp.expect_error('L2 unpaid line',
    pg_temp.error_of(format(
      'INSERT INTO refunds (registration_id, payment_id, reason) SELECT id, current_payment_id, ''tournament_cancelled'' FROM registrations WHERE id = %L',
      (v_pending->'items'->0->>'registration_id')::uuid)),
    '23514%REFUND_LINE_NOT_PAID%');
  UPDATE payments SET gross_amount_cents = 0, platform_fee_cents = 0, net_amount_cents = 0 WHERE id = v_line_kid;
  PERFORM pg_temp.expect_error('L2 free line',
    pg_temp.error_of(format(
      'INSERT INTO refunds (registration_id, payment_id, reason) VALUES (%L, %s, ''tournament_cancelled'')', v_reg_kid, v_line_kid)),
    '23514%REFUND_LINE_NOT_PAID%');
  RAISE NOTICE 'L2 PASS — an unpaid or free line can''t be refunded';

  -- ===== L3: the registration's own line, once ==============================
  PERFORM pg_temp.expect_error('L3 another registration''s line',
    pg_temp.error_of(format(
      'INSERT INTO refunds (registration_id, payment_id, reason) VALUES (%L, %s, ''tournament_cancelled'')', v_reg_a, v_line_kid)),
    '23503%refunds_payment_id_registration_id_fkey%');
  PERFORM pg_temp.expect_error('L3 twice',
    pg_temp.error_of(format(
      'INSERT INTO refunds (registration_id, payment_id, amount_cents, reason) VALUES (%L, %s, 1, ''gateway_dashboard'')', v_reg_a, v_line_a)),
    '23514%REFUND_EXCEEDS_PAYMENT%');
  INSERT INTO refunds (registration_id, payment_id, reason) VALUES (v_reg_a, v_line_a, 'gateway_dashboard');
  IF (SELECT count(*) FROM refunds WHERE payment_id = v_line_a) <> 1 THEN
    RAISE EXCEPTION 'L3 FAIL: with nothing left, a refund of the rest should be skipped';
  END IF;
  RAISE NOTICE 'L3 PASS — the line is the registration''s own, and its refunds stop at what was paid';

  -- ===== L4: RLS ============================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM refunds WHERE id = v_refund) THEN
    RESET ROLE;
    RAISE EXCEPTION 'L4 FAIL: the player should read their refund';
  END IF;
  BEGIN
    UPDATE checkout_refunds SET processed_at = now() WHERE id = test.checkout_refund(v_refund);
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM refunds WHERE id = v_refund) THEN
    RESET ROLE;
    RAISE EXCEPTION 'L4 FAIL: the organizer should read its tournament''s refund';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM refunds) THEN
    RESET ROLE;
    RAISE EXCEPTION 'L4 FAIL: another player should read nothing';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM refunds) THEN
    RESET ROLE;
    RAISE EXCEPTION 'L4 FAIL: another organization should read nothing';
  END IF;
  RESET ROLE;
  IF (SELECT processed_at FROM checkout_refunds WHERE id = test.checkout_refund(v_refund)) IS NOT NULL THEN
    RAISE EXCEPTION 'L4 FAIL: a client update went through';
  END IF;
  RAISE NOTICE 'L4 PASS — the player and the organizer read a refund; nobody else, and no client writes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
