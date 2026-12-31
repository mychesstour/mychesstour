-- =============================================================================
-- DB regression test for early_payout_requests and early_payout_problem
-- (#1116):
--   EP1 CHECKs: a positive amount, slot 1 or 2, a reason, a rejection needs
--       a note, a pending request has no review
--   EP2 slots: two requests not rejected per tournament; a rejected request
--       holds none; one pending at a time
--   EP3 early_payout_problem: none for a payable tournament; a pending
--       request is in flight (but not for itself under review); an approved
--       request's transfer is in flight while pending; a failed transfer
--       keeps its slot, so two such requests reach the limit; a beneficiary
--       or a cancellation blocks it
--   EP4 RLS: organization staff with payout.read and platform admins read
--       requests; other organizations don't; no client writes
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

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := pg_temp.checkout(p_payer, p_t, VARIADIC p_players);
BEGIN
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
END $$;

CREATE FUNCTION pg_temp.payable_org(p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := test.organization(p_name);
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organizer_agreement_acceptances (organization_id, version)
  VALUES (v_org, current_organizer_agreement_version());
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder,
                                          account_number, status, is_active, gateway_bank_account_id, checked_at)
  VALUES (v_org, 'Maybank', 'MBBEMYKL', p_name, lpad((abs(hashtext(p_name)) % 1000000000)::text, 10, '1'), 'verified', true,
          abs(hashtext(p_name)), now());
  RETURN v_org;
END $$;

CREATE FUNCTION pg_temp.request(p_t uuid, p_seq int, p_status text DEFAULT 'pending', p_amount int DEFAULT 1500) RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO early_payout_requests (tournament_id, request_seq, amount_cents, reason, status, reviewed_at, review_note)
  VALUES (p_t, p_seq, p_amount, 'Venue deposit', p_status::approval_status,
          CASE WHEN p_status <> 'pending' THEN now() END,
          CASE WHEN p_status = 'rejected' THEN 'Not yet' END)
  RETURNING id;
$$;

CREATE FUNCTION pg_temp.transfer(p_t uuid, p_req integer) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO payouts (tournament_id, recipient_org_id, early_payout_request_id, amount_cents)
  SELECT p_t, organization_id, p_req, 1500 FROM tournaments WHERE id = p_t
  RETURNING id;
$$;

DO $$
DECLARE
  v_org    uuid := pg_temp.payable_org('EP ORG');
  v_other  uuid := pg_temp.payable_org('EP OTHER');
  v_admin  uuid := test.admin();
  v_staff  uuid := test.account('ep-staff@test.local', 'Ep', 'Staff');
  v_rival  uuid := test.account('ep-rival@test.local', 'Ep', 'Rival');
  v_a      uuid := pg_temp.family('ep-a@test.local');
  v_b      uuid := pg_temp.family('ep-b@test.local');
  v_t      uuid;
  v_t2     uuid;
  v_r1     integer;
  v_r2     integer;
  v_pay    uuid;
  v_n      integer;
BEGIN
  PERFORM test.grant(v_staff, 'admin', v_org);
  PERFORM test.grant(v_rival, 'admin', v_other);
  v_t := pg_temp.tournament(v_org, 'EP OPEN', 4000);
  PERFORM pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  PERFORM pg_temp.paid(v_b, v_t, test.player_of(v_b), pg_temp.dependent_of(v_b));

  -- ===== EP1: CHECKs ========================================================
  PERFORM pg_temp.expect_error('EP1 amount',
    pg_temp.error_of(format('SELECT pg_temp.request(%L, 1, ''pending'', 0)', v_t)), '23514%chk_early_payout_requests_amount_positive%');
  PERFORM pg_temp.expect_error('EP1 slot',
    pg_temp.error_of(format('SELECT pg_temp.request(%L, 3)', v_t)), '23514%chk_early_payout_requests_request_seq%');
  PERFORM pg_temp.expect_error('EP1 reason',
    pg_temp.error_of(format('INSERT INTO early_payout_requests (tournament_id, request_seq, amount_cents, reason) VALUES (%L, 1, 1500, ''  '')', v_t)),
    '23514%chk_early_payout_requests_reason%');
  PERFORM pg_temp.expect_error('EP1 rejection note',
    pg_temp.error_of(format('INSERT INTO early_payout_requests (tournament_id, request_seq, amount_cents, reason, status, reviewed_at) VALUES (%L, 1, 1500, ''x'', ''rejected'', now())', v_t)),
    '23514%chk_early_payout_requests_review_note%');
  PERFORM pg_temp.expect_error('EP1 pending reviewed',
    pg_temp.error_of(format('INSERT INTO early_payout_requests (tournament_id, request_seq, amount_cents, reason, reviewed_at) VALUES (%L, 1, 1500, ''x'', now())', v_t)),
    '23514%chk_early_payout_requests_review_shape%');
  RAISE NOTICE 'EP1 PASS — amount, slot, reason and review shape are checked';

  -- ===== EP3 (first half): nothing in flight yet ============================
  IF early_payout_problem(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'EP3 FAIL: a payable tournament should have no problem, got %', early_payout_problem(v_t);
  END IF;

  -- ===== EP2: slots =========================================================
  v_r1 := pg_temp.request(v_t, 1);
  IF early_payout_problem(v_t) IS DISTINCT FROM 'early_payout_in_flight'
     OR early_payout_problem(v_t, v_r1) IS NOT NULL THEN
    RAISE EXCEPTION 'EP3 FAIL: a pending request is in flight except for itself, got % / %',
      early_payout_problem(v_t), early_payout_problem(v_t, v_r1);
  END IF;
  PERFORM pg_temp.expect_error('EP2 one pending',
    pg_temp.error_of(format('SELECT pg_temp.request(%L, 2)', v_t)), '23505%uq_early_payout_requests_one_pending%');
  UPDATE early_payout_requests SET status = 'approved', reviewed_at = now() WHERE id = v_r1;
  PERFORM pg_temp.expect_error('EP2 slot taken',
    pg_temp.error_of(format('SELECT pg_temp.request(%L, 1)', v_t)), '23505%uq_early_payout_requests_seq%');
  PERFORM pg_temp.request(v_t, 2, 'rejected');
  PERFORM pg_temp.request(v_t, 1, 'rejected');
  RAISE NOTICE 'EP2 PASS — two slots, rejected requests hold none, one pending at a time';

  -- ===== EP3: transfers, limit, beneficiary, cancellation ===================
  v_pay := pg_temp.transfer(v_t, v_r1);
  IF early_payout_problem(v_t) IS DISTINCT FROM 'early_payout_in_flight' THEN
    RAISE EXCEPTION 'EP3 FAIL: a pending transfer should be in flight, got %', early_payout_problem(v_t);
  END IF;
  UPDATE payouts SET status = 'failed', failure_reason = 'Bank rejected', processed_at = now() WHERE id = v_pay;
  IF early_payout_problem(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'EP3 FAIL: a failed transfer is no longer in flight, got %', early_payout_problem(v_t);
  END IF;
  v_r2 := pg_temp.request(v_t, 2, 'approved');
  IF early_payout_problem(v_t) IS DISTINCT FROM 'early_payout_limit_reached'
     OR early_payout_problem(v_t, v_r2) IS NOT NULL THEN
    RAISE EXCEPTION 'EP3 FAIL: two requests (one with a failed transfer) reach the limit, got % / %',
      early_payout_problem(v_t), early_payout_problem(v_t, v_r2);
  END IF;

  v_t2 := pg_temp.tournament(v_org, 'EP SECOND', 4000);
  UPDATE tournament_details SET beneficiary_organization_id = v_other WHERE tournament_id = v_t2;
  PERFORM pg_temp.paid(v_a, v_t2, test.player_of(v_a), pg_temp.dependent_of(v_a));
  IF early_payout_problem(v_t2) IS DISTINCT FROM 'beneficiary_set' THEN
    RAISE EXCEPTION 'EP3 FAIL: a beneficiary should block early payouts, got %', early_payout_problem(v_t2);
  END IF;
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t2;
  IF early_payout_problem(v_t2) IS DISTINCT FROM 'tournament_cancelled' THEN
    RAISE EXCEPTION 'EP3 FAIL: a cancelled tournament should block early payouts, got %', early_payout_problem(v_t2);
  END IF;
  RAISE NOTICE 'EP3 PASS — in flight, a failed transfer keeping its slot, the limit, beneficiary and cancellation';

  -- ===== EP4: RLS ===========================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM early_payout_requests;
  IF v_n <> 4 THEN RESET ROLE; RAISE EXCEPTION 'EP4 FAIL: organization staff should read its 4 requests, read %', v_n; END IF;
  BEGIN
    INSERT INTO early_payout_requests (tournament_id, request_seq, amount_cents, reason) VALUES (v_t, 1, 1500, 'x');
    RESET ROLE; RAISE EXCEPTION 'EP4 FAIL: a client insert went through';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rival, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM early_payout_requests;
  IF v_n <> 0 THEN RESET ROLE; RAISE EXCEPTION 'EP4 FAIL: another organization read % requests', v_n; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM early_payout_requests;
  IF v_n <> 4 THEN RESET ROLE; RAISE EXCEPTION 'EP4 FAIL: a platform admin should read every request, read %', v_n; END IF;
  RESET ROLE;
  RAISE NOTICE 'EP4 PASS — staff and admins read requests, other organizations don''t, no client writes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
