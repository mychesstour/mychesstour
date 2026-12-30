-- =============================================================================
-- DB regression test: one CHIP refund per checkout (#1258, ADR 0044)
--
--   K1  cancelling with 4 players in one checkout makes one checkout refund for
--       the full amount; settling it books one ledger entry per player, and
--       the organizer's balance is zero. Settling twice books nothing more
--   K2  players on different fees are refunded the right total
--   K3  two checkouts by one payer make two refunds
--   K4  with 2 of 4 already refunded, a cancellation makes one refund for the
--       other 2
--   K5  a line charged back after the refund was queued is left out of the
--       amount, the rest settle, and it is due on its own if the dispute is won
--   K6  a failed refund is on the stuck list once, with its players and total,
--       and one retry refunds all of them
--   K7  a payment that clears after the cancellation, an entry paid for twice
--       among its players, makes one refund for everybody
--   K8  a refund joins its checkout's refund only until that one is sent; a
--       line that already has a refund leaves no empty checkout refund behind
--   K9  a refund can't be part of another checkout's refund, and one refund of
--       a settled checkout refund can't be left unbooked
--   K10 the payer, a guardian and the organizer's staff see it; a stranger
--       doesn't; clients write nothing. Changes are audited under the
--       organization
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

CREATE FUNCTION pg_temp.request(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_cancellation_requests (tournament_id, reason)
  VALUES (p_t, 'Venue lost') RETURNING id;
$$;

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, p_players uuid[], p_purchase text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := start_checkout(p_payer, p_t,
    (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(p_players) p));
BEGIN
  UPDATE checkout_attempts SET chip_purchase_id = p_purchase WHERE id = (v_res->>'checkout_attempt_id')::uuid;
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
  RETURN (v_res->>'checkout_attempt_id')::uuid;
END $$;

-- A payer with three dependents: their players, the payer's first.
CREATE FUNCTION pg_temp.family(p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  i      integer;
BEGIN
  PERFORM test.account('kr-' || p_name || '@test.local', p_name, 'Payer', v_user);
  FOR i IN 1..3 LOOP
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_user, test.dependent('Kid' || i, p_name, (current_date - interval '10 years')::date), 'parent', 'minor');
  END LOOP;
  RETURN v_user;
END $$;

CREATE FUNCTION pg_temp.players(p_user uuid) RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT test.player_of(p_user) || (
    SELECT array_agg(g.dependent_player_id ORDER BY p.first_name)
    FROM guardianships g JOIN players p ON p.id = g.dependent_player_id
    WHERE g.guardian_user_id = p_user);
$$;

CREATE FUNCTION pg_temp.cancel(p_t uuid) RETURNS void
LANGUAGE sql AS $$
  SELECT review_tournament_cancellation(pg_temp.request(p_t), (SELECT user_id FROM user_global_roles ORDER BY user_id LIMIT 1), 'approve', NULL);
$$;

CREATE FUNCTION pg_temp.queue(p_checkout uuid, VARIADIC p_players uuid[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT p.registration_id, p.id, 'tournament_rescheduled'
  FROM payments p JOIN registrations r ON r.id = p.registration_id
  WHERE p.checkout_attempt_id = p_checkout AND r.player_id = ANY (p_players);
$$;

DO $$
DECLARE
  v_org      uuid := test.organization('KR ORG');
  v_admin    uuid := test.admin();
  v_owner    uuid := test.account('kr-owner@test.local', 'O', 'K');
  v_stranger uuid := test.account('kr-stranger@test.local', 'S', 'K');
  v_a        uuid := pg_temp.family('Ana');
  v_p        uuid[];
  v_t        uuid;
  v_c        uuid;
  v_c2       uuid;
  v_id       integer;
  v_id2      integer;
  v_res      jsonb;
  v_row      record;
  v_n        integer;
  c_age      constant interval := interval '15 minutes';
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  PERFORM test.grant(v_owner, 'owner', v_org);
  v_p := pg_temp.players(v_a);

  -- ===== K1 =================================================================
  v_t := pg_temp.tournament(v_org, 'K1', 4000);
  v_c := pg_temp.paid(v_a, v_t, v_p, 'kr-1');
  PERFORM pg_temp.cancel(v_t);
  SELECT count(*), min(id) INTO v_n, v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  IF v_n <> 1 OR (SELECT count(*) FROM refunds WHERE checkout_refund_id = v_id) <> 4 THEN
    RAISE EXCEPTION 'K1 FAIL: % checkout refunds, expected one with 4 players', v_n;
  END IF;
  IF (SELECT count(*) FROM list_unfired_cancellation_refunds('0', 100) WHERE tournament_id = v_t) <> 1 THEN
    RAISE EXCEPTION 'K1 FAIL: the sweep should have one refund to send';
  END IF;
  v_res := claim_refund_fire(v_id, c_age);
  IF NOT (v_res->>'claimed')::boolean OR (v_res->>'refund_amount_cents')::integer <> 16000
     OR (v_res->>'purchase_total_cents')::integer <> 16000 OR v_res->>'original_chip_purchase_id' <> 'kr-1' THEN
    RAISE EXCEPTION 'K1 FAIL: claim returned %', v_res;
  END IF;
  IF claim_refund_fire(v_id, c_age)->>'reason' <> 'in_flight' THEN
    RAISE EXCEPTION 'K1 FAIL: a second claim should be refused';
  END IF;
  v_res := settle_refund(v_id, 'kr-chip-1', true);
  IF NOT (v_res->>'newly_settled')::boolean
     OR (SELECT (count(*), sum(amount_cents), count(DISTINCT payment_id)) FROM ledger WHERE tournament_id = v_t AND type = 'refund')
        IS DISTINCT FROM (4::bigint, -16000::bigint, 4::bigint) THEN
    RAISE EXCEPTION 'K1 FAIL: expected 4 entries of -16000 in all, got %',
      (SELECT jsonb_agg(l) FROM ledger l WHERE l.tournament_id = v_t);
  END IF;
  IF (settle_refund(v_id, 'kr-chip-1', true)->>'newly_settled')::boolean
     OR (SELECT count(*) FROM ledger WHERE tournament_id = v_t AND type = 'refund') <> 4 THEN
    RAISE EXCEPTION 'K1 FAIL: settling again should change nothing';
  END IF;
  IF (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 0 THEN
    RAISE EXCEPTION 'K1 FAIL: the organizer''s balance should be zero';
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RAISE NOTICE 'K1 PASS — four players, one CHIP refund, four ledger entries, balance zero';

  -- ===== K2, K3 =============================================================
  v_t := pg_temp.tournament(v_org, 'K2', 4000);
  UPDATE tournaments SET age_cutoff = 'birthday' WHERE id = v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, max_age)
  VALUES (v_t, 2, 'age_based', 2000, 18);
  v_res := start_checkout(v_a, v_t, jsonb_build_array(
    jsonb_build_object('player_id', v_p[1], 'entry_fee_id', 1),
    jsonb_build_object('player_id', v_p[2], 'entry_fee_id', 2),
    jsonb_build_object('player_id', v_p[3], 'entry_fee_id', 2)));
  v_c := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET chip_purchase_id = 'kr-2a' WHERE id = v_c;
  PERFORM settle_checkout_attempt(v_c, true, 8000, 'fpx_b2c');
  v_c2 := pg_temp.paid(v_a, v_t, v_p[4:4], 'kr-2b');
  PERFORM pg_temp.cancel(v_t);
  IF (SELECT array_agg(checkout_attempt_id ORDER BY checkout_attempt_id) FROM checkout_refunds WHERE checkout_attempt_id IN (v_c, v_c2))
     IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_c, v_c2]) x) THEN
    RAISE EXCEPTION 'K3 FAIL: expected one refund per checkout';
  END IF;
  SELECT id INTO v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  IF (claim_refund_fire(v_id, c_age)->>'refund_amount_cents')::integer <> 8000 THEN
    RAISE EXCEPTION 'K2 FAIL: 4000 + 2000 + 2000 should be refunded';
  END IF;
  RAISE NOTICE 'K2, K3 PASS — different fees add up, and each checkout has its own refund';

  -- ===== K4 =================================================================
  v_t := pg_temp.tournament(v_org, 'K4', 4000);
  v_c := pg_temp.paid(v_a, v_t, v_p, 'kr-4');
  PERFORM pg_temp.queue(v_c, v_p[1]);
  PERFORM pg_temp.queue(v_c, v_p[2]);
  SELECT count(*), min(id) INTO v_n, v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'K4 FAIL: two players refunded one after the other should share an unsent refund, got %', v_n;
  END IF;
  PERFORM claim_refund_fire(v_id, c_age);
  PERFORM settle_refund(v_id, 'kr-chip-4a', true);
  UPDATE registrations SET status = 'withdrawn', cancelled_at = now() WHERE tournament_id = v_t AND player_id = ANY (v_p[1:2]);
  PERFORM pg_temp.cancel(v_t);
  SELECT count(*), max(id) INTO v_n, v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  v_res := claim_refund_fire(v_id, c_age);
  IF v_n <> 2 OR (v_res->>'refund_amount_cents')::integer <> 8000 OR (v_res->>'already_refunded_cents')::integer <> 8000 THEN
    RAISE EXCEPTION 'K4 FAIL: expected one more refund of 8000 after 8000, got % refunds, %', v_n, v_res;
  END IF;
  PERFORM settle_refund(v_id, 'kr-chip-4b', true);
  IF (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 0 THEN
    RAISE EXCEPTION 'K4 FAIL: the organizer''s balance should be zero';
  END IF;
  RAISE NOTICE 'K4 PASS — the players left get one more refund';

  -- ===== K5 =================================================================
  v_t := pg_temp.tournament(v_org, 'K5', 4000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:3], 'kr-5');
  PERFORM pg_temp.cancel(v_t);
  SELECT id INTO v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  IF (record_chargeback('kr-cb-5', 'kr-5', 4000)->>'booked_cents')::integer <> 4000 THEN
    RAISE EXCEPTION 'K5 SETUP FAIL: one line should be charged back';
  END IF;
  v_res := claim_refund_fire(v_id, c_age);
  IF (v_res->>'refund_amount_cents')::integer <> 8000 OR (SELECT count(*) FROM refunds WHERE checkout_refund_id = v_id) <> 2 THEN
    RAISE EXCEPTION 'K5 FAIL: the charged-back line should be left out, got %', v_res;
  END IF;
  PERFORM settle_refund(v_id, 'kr-chip-5', true);
  SELECT id INTO v_id2 FROM checkout_refunds WHERE checkout_attempt_id = v_c AND id <> v_id;
  IF (SELECT count(*) FROM refunds WHERE checkout_refund_id = v_id2) <> 1
     OR claim_refund_fire(v_id2, c_age)->>'reason' <> 'charged_back'
     OR EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds('0', 100) WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'K5 FAIL: the charged-back line should wait on its own, unsent';
  END IF;
  PERFORM record_chargeback_reversal('kr-cb-5', 'kr-5');
  IF (SELECT array_agg(checkout_refund_id) FROM list_unfired_cancellation_refunds('0', 100) WHERE tournament_id = v_t)
     IS DISTINCT FROM ARRAY[v_id2]
     OR (claim_refund_fire(v_id2, c_age)->>'refund_amount_cents')::integer <> 4000 THEN
    RAISE EXCEPTION 'K5 FAIL: once the dispute is won, that line is due';
  END IF;
  RAISE NOTICE 'K5 PASS — a charged-back line is left out, and due again if the dispute is won';

  -- ===== K6 =================================================================
  v_t := pg_temp.tournament(v_org, 'K6', 4000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:2], 'kr-6');
  PERFORM pg_temp.cancel(v_t);
  SELECT id INTO v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  PERFORM claim_refund_fire(v_id, c_age);
  IF NOT (settle_refund(v_id, NULL, false)->>'newly_failed')::boolean
     OR (settle_refund(v_id, NULL, false)->>'newly_failed')::boolean THEN
    RAISE EXCEPTION 'K6 FAIL: only the first failure is new';
  END IF;
  UPDATE checkout_refunds SET last_fired_at = now() - interval '20 minutes' WHERE id = v_id;
  SELECT count(*) OVER () AS n, s.* INTO v_row FROM list_stuck_refunds(c_age) s WHERE s.tournament_id = v_t;
  IF v_row.n <> 1 OR v_row.checkout_refund_id <> v_id OR v_row.amount_cents <> 8000
     OR v_row.player_names <> ARRAY['Ana Payer', 'Kid1 Ana'] OR v_row.payer_name <> 'Ana Payer' THEN
    RAISE EXCEPTION 'K6 FAIL: stuck list has %', row_to_json(v_row);
  END IF;
  PERFORM claim_refund_fire(v_id, c_age);
  PERFORM settle_refund(v_id, 'kr-chip-6', true);
  IF (SELECT sum(amount_cents) FROM ledger WHERE tournament_id = v_t AND type = 'refund') <> -8000
     OR EXISTS (SELECT 1 FROM list_stuck_refunds(c_age) WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'K6 FAIL: one retry should refund both players';
  END IF;
  RAISE NOTICE 'K6 PASS — a failed refund is listed once, and one retry refunds everybody';

  -- ===== K7 =================================================================
  v_t := pg_temp.tournament(v_org, 'K7', 4000);
  v_res := start_checkout(v_a, v_t, (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(v_p[1:2]) p));
  v_c := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET chip_purchase_id = 'kr-7a', created_at = now() - interval '20 minutes', due_at = now() - interval '10 minutes' WHERE id = v_c;
  PERFORM expire_stale_pending_payments();
  v_c2 := pg_temp.paid(v_a, v_t, v_p[1:1], 'kr-7b');
  PERFORM pg_temp.cancel(v_t);
  PERFORM settle_checkout_attempt(v_c, true, 8000, 'fpx_b2c');
  IF (SELECT array_agg(rf.reason::text ORDER BY rf.reason) FROM refunds rf JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
      WHERE cr.checkout_attempt_id = v_c) IS DISTINCT FROM ARRAY['tournament_cancelled', 'duplicate_payment']
     OR (SELECT count(*) FROM checkout_refunds WHERE checkout_attempt_id = v_c) <> 1 THEN
    RAISE EXCEPTION 'K7 FAIL: a late payment should be refunded once, for both players';
  END IF;
  RAISE NOTICE 'K7 PASS — a payment that clears after the cancellation is refunded once';

  -- ===== K8 =================================================================
  v_t := pg_temp.tournament(v_org, 'K8', 4000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:3], 'kr-8');
  PERFORM pg_temp.queue(v_c, v_p[1]);
  SELECT id INTO v_id FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  PERFORM claim_refund_fire(v_id, c_age);
  PERFORM pg_temp.queue(v_c, v_p[2]);
  IF (SELECT count(*) FROM refunds WHERE checkout_refund_id = v_id) <> 1
     OR (SELECT count(*) FROM checkout_refunds WHERE checkout_attempt_id = v_c) <> 2 THEN
    RAISE EXCEPTION 'K8 FAIL: a refund already sent must not gain a player';
  END IF;
  SELECT max(id) INTO v_id2 FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  PERFORM claim_refund_fire(v_id2, c_age);
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT p.registration_id, p.id, 'tournament_cancelled' FROM payments p JOIN refunds rf ON rf.payment_id = p.id
  WHERE p.checkout_attempt_id = v_c
  ON CONFLICT (payment_id) DO NOTHING;
  IF (SELECT count(*) FROM checkout_refunds WHERE checkout_attempt_id = v_c) <> 2 THEN
    RAISE EXCEPTION 'K8 FAIL: a skipped insert left an empty checkout refund';
  END IF;
  RAISE NOTICE 'K8 PASS — refunds join only an unsent one, and a skipped insert leaves nothing';

  -- ===== K9 =================================================================
  PERFORM pg_temp.expect_error('K9 other checkout', pg_temp.error_of(format(
    'UPDATE refunds SET checkout_refund_id = (SELECT max(id) FROM checkout_refunds WHERE checkout_attempt_id = %L) WHERE checkout_refund_id = %s', v_c2, v_id)),
    '23514%REFUND_WRONG_CHECKOUT%');
  PERFORM pg_temp.expect_error('K9 unbooked', pg_temp.error_of(format(
    'SET CONSTRAINTS trg_refunds_booked IMMEDIATE; UPDATE checkout_refunds SET processed_at = now() WHERE id = %s', v_id)),
    '23514%REFUND_NOT_BOOKED%');
  RAISE NOTICE 'K9 PASS — a refund stays with its checkout, and settles only with its ledger entries';

  -- ===== K10 ================================================================
  IF (SELECT organization_id FROM audit_logs WHERE table_name = 'checkout_refunds' AND record_id = v_id::text AND action = 'INSERT')
     IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'K10 FAIL: changes should be audited under the organization';
  END IF;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM checkout_refunds WHERE id = v_id2) THEN
    RAISE EXCEPTION 'K10 FAIL: the guardian should see the refund of a dependent';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM checkout_refunds WHERE id = v_id) THEN
    RAISE EXCEPTION 'K10 FAIL: the organizer''s owner should see it';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM checkout_refunds) THEN
    RAISE EXCEPTION 'K10 FAIL: a stranger should see none';
  END IF;
  PERFORM pg_temp.expect_error('K10 write', pg_temp.error_of('UPDATE checkout_refunds SET processed_at = now()'), '42501%');
  RESET ROLE;
  RAISE NOTICE 'K10 PASS — seen by those who see the refund, written by nobody, audited';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
