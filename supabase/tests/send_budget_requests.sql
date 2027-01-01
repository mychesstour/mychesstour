-- =============================================================================
-- DB regression test for send_budget_requests (#1117):
--   SB1 one pending request platform-wide; once it is approved or expired a
--       new one can be made; a CHIP send limit is recorded once
--   SB2 CHECKs: a positive amount, one outcome, an expiry reason only on an
--       expired request, outcomes not before the request
--   SB3 RLS: platform admins read requests; organization staff and players
--       don't; no client writes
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
  v_admin uuid := test.admin();
  v_org   uuid := test.organization('SB ORG');
  v_staff uuid := test.account('sb-staff@test.local', 'Sb', 'Staff');
  v_r1    integer;
  v_n     integer;
BEGIN
  PERFORM test.grant(v_staff, 'owner', v_org);
  DELETE FROM send_budget_requests;

  -- ===== SB1: one pending ===================================================
  INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents) VALUES (901, 10100) RETURNING id INTO v_r1;
  PERFORM pg_temp.expect_error('SB1 second pending',
    pg_temp.error_of('INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents) VALUES (902, 5000)'),
    '23505%uq_send_budget_requests_one_pending%');
  UPDATE send_budget_requests SET expired_at = now(), expiry_reason = 'Superseded' WHERE id = v_r1;
  INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents) VALUES (902, 5000);
  UPDATE send_budget_requests SET approved_at = now() WHERE gateway_budget_request_id = 902;
  INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents) VALUES (903, 5000);
  PERFORM pg_temp.expect_error('SB1 same limit',
    pg_temp.error_of('UPDATE send_budget_requests SET approved_at = now() WHERE gateway_budget_request_id = 903; INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, approved_at) VALUES (901, 5000, now())'),
    '23505%uq_send_budget_requests_gateway_budget_request%');
  RAISE NOTICE 'SB1 PASS — one pending platform-wide, replaced once it ends, each CHIP limit once';

  -- ===== SB2: CHECKs ========================================================
  PERFORM pg_temp.expect_error('SB2 amount',
    pg_temp.error_of('INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, approved_at) VALUES (910, 0, now())'),
    '23514%chk_send_budget_requests_amount_positive%');
  PERFORM pg_temp.expect_error('SB2 one outcome',
    pg_temp.error_of('INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, approved_at, expired_at) VALUES (911, 100, now(), now())'),
    '23514%chk_send_budget_requests_outcome%');
  PERFORM pg_temp.expect_error('SB2 reason without expiry',
    pg_temp.error_of('INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, approved_at, expiry_reason) VALUES (912, 100, now(), ''x'')'),
    '23514%chk_send_budget_requests_expiry_reason%');
  PERFORM pg_temp.expect_error('SB2 approved before',
    pg_temp.error_of('INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, approved_at) VALUES (913, 100, now() - interval ''1 day'')'),
    '23514%chk_send_budget_requests_approved_at%');
  PERFORM pg_temp.expect_error('SB2 expired before',
    pg_temp.error_of('INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, expired_at) VALUES (914, 100, now() - interval ''1 day'')'),
    '23514%chk_send_budget_requests_expired_at%');
  RAISE NOTICE 'SB2 PASS — amount, one outcome, expiry reason and outcome times are checked';

  -- ===== SB3: RLS ===========================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM send_budget_requests;
  IF v_n <> 3 THEN RESET ROLE; RAISE EXCEPTION 'SB3 FAIL: a platform admin should read every request, read %', v_n; END IF;
  BEGIN
    INSERT INTO send_budget_requests (gateway_budget_request_id, amount_cents, approved_at) VALUES (920, 100, now());
    RESET ROLE; RAISE EXCEPTION 'SB3 FAIL: a client insert went through';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM send_budget_requests;
  IF v_n <> 0 THEN RESET ROLE; RAISE EXCEPTION 'SB3 FAIL: organization staff read % requests', v_n; END IF;
  RESET ROLE;
  RAISE NOTICE 'SB3 PASS — platform admins read requests, others don''t, no client writes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
