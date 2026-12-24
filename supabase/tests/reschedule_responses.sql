-- =============================================================================
-- DB regression test for tournament_reschedule_responses and
-- choose_reschedule_option (#1115, #592):
--   RS1 keep records the choice, who responded and when, and leaves the
--       registration confirmed; switching to refund queues a
--       tournament_rescheduled refund pinned to the paid line, withdraws the
--       registration and points the response at the refund; the result
--       carries responded_at and refund_id. A guardian can respond for a
--       dependent.
--   RS2 refusals: someone who can't act for the player
--       (RESCHEDULE_CHOICE_FORBIDDEN), a refund already taken, a passed
--       deadline, a cancelled tournament, a refund of a free entry
--       (nothing_to_refund; keep still works), a refund of an entry whose
--       money went back through a chargeback (charged_back), no response (P0002), no choice
--       (22023)
--   RS3 CHECKs: a refund choice needs its refund, a responder needs a time,
--       a choice needs a time
--   RS4 RLS: the player and whoever acts for them, and platform admins, read
--       a response; another player doesn't; no client writes one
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

CREATE FUNCTION pg_temp.approved_reschedule(p_t uuid, p_deadline timestamptz) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_req integer;
BEGIN
  INSERT INTO tournament_reschedule_requests (
    tournament_id, old_start_date, old_end_date, new_start_date, new_end_date, reason,
    status, reviewed_at, choice_deadline
  )
  SELECT id, start_date, end_date, start_date + 7, end_date + 7, 'Venue moved',
         'approved', now(), p_deadline
  FROM tournaments WHERE id = p_t
  RETURNING id INTO v_req;
  INSERT INTO tournament_reschedule_responses (request_id, registration_id)
  SELECT v_req, id FROM registrations WHERE tournament_id = p_t AND status = 'confirmed';
  RETURN v_req;
END $$;

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := pg_temp.checkout(p_payer, p_t, VARIADIC p_players);
BEGIN
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
  RETURN v_res;
END $$;

CREATE FUNCTION pg_temp.choose_sql(p_reg uuid, p_actor uuid, p_choice text) RETURNS text
LANGUAGE sql AS $$
  SELECT format('SELECT choose_reschedule_option(%L, %L, %L)', p_reg, p_actor, p_choice);
$$;

DO $$
DECLARE
  v_org     uuid := test.organization('RS ORG');
  v_admin   uuid := test.admin();
  v_a       uuid;
  v_b       uuid;
  v_t       uuid;
  v_req     integer;
  v_res     jsonb;
  v_reg_a   uuid;
  v_reg_kid uuid;
  v_reg_b   uuid;
  v_resp    tournament_reschedule_responses;
  v_reg     registrations;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_a := pg_temp.family('rs-a@test.local');
  v_b := pg_temp.family('rs-b@test.local');
  v_t := pg_temp.tournament(v_org, 'RS OPEN', 4000);
  v_res := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  v_reg_a   := (v_res->'items'->0->>'registration_id')::uuid;
  v_reg_kid := (v_res->'items'->1->>'registration_id')::uuid;
  v_res := pg_temp.paid(v_b, v_t, test.player_of(v_b));
  v_reg_b := (v_res->'items'->0->>'registration_id')::uuid;
  v_req := pg_temp.approved_reschedule(v_t, now() + interval '3 days');

  -- ===== RS1: keep, then refund =============================================
  v_res := choose_reschedule_option(v_reg_kid, v_a, 'keep');
  SELECT * INTO v_resp FROM tournament_reschedule_responses WHERE request_id = v_req AND registration_id = v_reg_kid;
  IF v_resp.choice <> 'keep' OR v_resp.responded_by <> v_a OR v_resp.responded_at IS NULL OR v_resp.refund_id IS NOT NULL
     OR (SELECT status FROM registrations WHERE id = v_reg_kid) <> 'confirmed'
     OR (v_res->>'responded_at') IS NULL OR v_res ? 'chosen_at' THEN
    RAISE EXCEPTION 'RS1 FAIL: keep by the guardian should be recorded, got % / %', row_to_json(v_resp), v_res;
  END IF;

  v_res := choose_reschedule_option(v_reg_kid, v_a, 'refund');
  SELECT * INTO v_resp FROM tournament_reschedule_responses WHERE request_id = v_req AND registration_id = v_reg_kid;
  SELECT * INTO v_reg FROM registrations WHERE id = v_reg_kid;
  IF v_resp.choice <> 'refund' OR v_resp.refund_id IS NULL OR (v_res->>'refund_id')::integer <> v_resp.refund_id
     OR v_reg.status <> 'withdrawn' OR v_reg.cancelled_at IS NULL
     OR (SELECT (reason, payment_id) FROM refunds WHERE id = v_resp.refund_id)
        IS DISTINCT FROM ('tournament_rescheduled'::refund_reason, v_reg.current_payment_id) THEN
    RAISE EXCEPTION 'RS1 FAIL: a refund choice should queue a refund of the line and withdraw the registration';
  END IF;
  RAISE NOTICE 'RS1 PASS — keep is recorded; refund queues a refund of the line and withdraws the registration';

  -- ===== RS2: refusals ======================================================
  PERFORM pg_temp.expect_error('RS2 stranger',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_a, v_b, 'keep')), 'P0001%RESCHEDULE_CHOICE_FORBIDDEN%');
  PERFORM pg_temp.expect_error('RS2 already refunded',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_kid, v_a, 'keep')), 'P0001%already_refunded%');
  UPDATE checkout_attempts SET chip_purchase_id = 'rs-cb'
  WHERE id = (SELECT p.checkout_attempt_id FROM payments p JOIN registrations r ON r.current_payment_id = p.id WHERE r.id = v_reg_b);
  PERFORM record_chargeback('rs-cb-1', 'rs-cb', (SELECT gross_amount_cents FROM payments
    WHERE id = (SELECT current_payment_id FROM registrations WHERE id = v_reg_b)));
  PERFORM pg_temp.expect_error('RS2 charged back',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_b, v_b, 'refund')), 'P0001%charged_back%');
  PERFORM record_chargeback_reversal('rs-cb-1', 'rs-cb');
  PERFORM pg_temp.expect_error('RS2 no choice',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_a, v_a, NULL)), '22023%');
  UPDATE payments SET gross_amount_cents = 0, platform_fee_cents = 0, net_amount_cents = 0
  WHERE id = (SELECT current_payment_id FROM registrations WHERE id = v_reg_b);
  PERFORM pg_temp.expect_error('RS2 free entry',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_b, v_b, 'refund')), 'P0001%nothing_to_refund%');
  PERFORM choose_reschedule_option(v_reg_b, v_b, 'keep');
  UPDATE tournament_reschedule_requests SET choice_deadline = now() - interval '1 minute' WHERE id = v_req;
  PERFORM pg_temp.expect_error('RS2 deadline',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_a, v_a, 'refund')), 'P0001%deadline_passed%');
  UPDATE tournament_reschedule_requests SET choice_deadline = now() + interval '3 days' WHERE id = v_req;
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  PERFORM pg_temp.expect_error('RS2 cancelled',
    pg_temp.error_of(pg_temp.choose_sql(v_reg_a, v_a, 'refund')), 'P0001%tournament_cancelled%');
  UPDATE tournaments SET status = 'published' WHERE id = v_t;
  PERFORM pg_temp.expect_error('RS2 no response',
    pg_temp.error_of(pg_temp.choose_sql(gen_random_uuid(), v_a, 'keep')), 'P0002%');
  RAISE NOTICE 'RS2 PASS — strangers, a second refund, the deadline, a cancellation, a free entry and no response are refused';

  -- ===== RS3: CHECKs ========================================================
  PERFORM pg_temp.expect_error('RS3 refund without refund',
    pg_temp.error_of(format('UPDATE tournament_reschedule_responses SET choice = ''refund'', responded_at = now() WHERE request_id = %s AND registration_id = %L', v_req, v_reg_a)),
    '23514%chk_tournament_reschedule_responses_refund%');
  PERFORM pg_temp.expect_error('RS3 responder without time',
    pg_temp.error_of(format('UPDATE tournament_reschedule_responses SET responded_by = %L WHERE request_id = %s AND registration_id = %L', v_a, v_req, v_reg_a)),
    '23514%chk_tournament_reschedule_responses_responded_by%');
  PERFORM pg_temp.expect_error('RS3 choice without time',
    pg_temp.error_of(format('UPDATE tournament_reschedule_responses SET choice = ''keep'' WHERE request_id = %s AND registration_id = %L', v_req, v_reg_a)),
    '23514%chk_tournament_reschedule_responses_shape%');
  RAISE NOTICE 'RS3 PASS — a refund choice needs its refund, and a response needs its time';

  -- ===== RS4: RLS ===========================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_reschedule_responses) <> 2 THEN
    RESET ROLE;
    RAISE EXCEPTION 'RS4 FAIL: the guardian should read their own and their dependent''s responses';
  END IF;
  BEGIN
    UPDATE tournament_reschedule_responses SET choice = 'keep', responded_at = now() WHERE registration_id = v_reg_a;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  IF (SELECT array_agg(registration_id) FROM tournament_reschedule_responses) IS DISTINCT FROM ARRAY[v_reg_b] THEN
    RESET ROLE;
    RAISE EXCEPTION 'RS4 FAIL: another player should read only their own response';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_reschedule_responses) <> 3 THEN
    RESET ROLE;
    RAISE EXCEPTION 'RS4 FAIL: a platform admin should read every response';
  END IF;
  RESET ROLE;
  IF (SELECT choice FROM tournament_reschedule_responses WHERE registration_id = v_reg_a) IS NOT NULL THEN
    RAISE EXCEPTION 'RS4 FAIL: a client update went through';
  END IF;
  RAISE NOTICE 'RS4 PASS — players read their own responses, admins read all, no client writes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
