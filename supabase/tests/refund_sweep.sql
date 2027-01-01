-- =============================================================================
-- DB regression test for the refund sweep's work list (#496):
--   * list_unfired_cancellation_refunds — the cancellation refunds nobody has
--     sent to CHIP yet, oldest first and capped, leaving out refunds queued
--     too recently, already fired, settled, with no CHIP purchase, or
--     on a tournament that isn't cancelled
--   * a refund still waiting when its line is charged back: the dispute is
--     booked, the refund is never sent, isn't stuck and doesn't hold payouts;
--     if the dispute is won, the refund is due again
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it builds throwaway fixtures and persists NOTHING.
-- A failing assertion RAISEs an exception (and rolls back); on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
--
-- now() is fixed for the whole transaction, so "queued 10 minutes ago" is set up
-- by writing created_at directly rather than by waiting.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org        uuid;
  v_cancelled  uuid;
  v_live       uuid;
  v_admin      uuid;
  v_user_a uuid; v_user_b uuid; v_user_c uuid; v_user_d uuid;
  v_reg_a  uuid; v_reg_b  uuid; v_reg_c  uuid; v_reg_d  uuid;
  v_pay    bigint;
  v_refund_a integer; v_refund_b integer; v_refund_c integer; v_refund_d integer;
  v_res     jsonb;
  v_gross   integer;
  v_request integer;
  v_ids     integer[];
  c_grace   constant interval := interval '1 minute';
BEGIN
  -- ---- fixtures -----------------------------------------------------------
  v_org := test.organization('SWEEP ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_admin := test.account('sweep-admin@test.local', 'Ad', 'T');
  PERFORM test.grant(v_admin, 'platform_admin');
  v_user_a := test.account('sweep-a@test.local', 'Aina', 'T');
  v_user_b := test.account('sweep-b@test.local', 'Badrul', 'T');
  v_user_c := test.account('sweep-c@test.local', 'Chen', 'T');
  v_user_d := test.account('sweep-d@test.local', 'Devi', 'T');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SWEEP CANCELLED', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_cancelled;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SWEEP LIVE', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_live;

  -- A, B, C paid for the tournament that gets cancelled. C's payment lost its
  -- CHIP purchase id (the no_purchase case).
  v_res := test.create_registration_with_payment(test.pid(v_user_a), v_cancelled, 'standard', 10000);
  v_reg_a := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;
  SELECT gross_amount_cents INTO v_gross FROM payments WHERE id = v_pay;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'fpx_b2c');
  UPDATE checkout_attempts SET gateway_transaction_id = 'sweep-purchase-a'
    WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = v_pay);

  v_res := test.create_registration_with_payment(test.pid(v_user_b), v_cancelled, 'standard', 10000);
  v_reg_b := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'visa');
  UPDATE checkout_attempts SET gateway_transaction_id = 'sweep-purchase-b'
    WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = v_pay);

  v_res := test.create_registration_with_payment(test.pid(v_user_c), v_cancelled, 'standard', 10000);
  v_reg_c := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'visa');
  UPDATE checkout_attempts SET gateway_transaction_id = NULL
    WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = v_pay);

  -- D paid for a tournament that is still on, and has a pending refund on it:
  -- the shape a player-requested refund awaiting review (#509) would have.
  v_res := test.create_registration_with_payment(test.pid(v_user_d), v_live, 'standard', 10000);
  v_reg_d := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'visa');
  UPDATE checkout_attempts SET gateway_transaction_id = 'sweep-purchase-d'
    WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = v_pay);
  INSERT INTO refunds (registration_id, payment_id, reason, created_at)
    VALUES (v_reg_d, (SELECT current_payment_id FROM registrations WHERE id = v_reg_d), 'tournament_cancelled', now() - interval '1 hour')
    RETURNING id INTO v_refund_d;

  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_cancelled, v_user_a, 'Venue fell through')
    RETURNING id INTO v_request;
  PERFORM review_tournament_cancellation(v_request, v_admin, 'approve', NULL);

  SELECT id INTO v_refund_a FROM refunds WHERE registration_id = v_reg_a;
  SELECT id INTO v_refund_b FROM refunds WHERE registration_id = v_reg_b;
  SELECT id INTO v_refund_c FROM refunds WHERE registration_id = v_reg_c;
  IF v_refund_a IS NULL OR v_refund_b IS NULL OR v_refund_c IS NULL THEN
    RAISE EXCEPTION 'SETUP FAIL: approve did not queue a refund for each paid player';
  END IF;

  -- ===== S1: a refund queued a moment ago waits out the grace period ========
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100)
             WHERE checkout_refund_id IN (test.checkout_refund(v_refund_a), test.checkout_refund(v_refund_b), test.checkout_refund(v_refund_c))) THEN
    RAISE EXCEPTION 'S1 FAIL: a refund queued moments ago was listed inside the grace period';
  END IF;
  RAISE NOTICE 'S1 PASS — a just-queued refund waits for the cancellation notice to go out';

  -- B was queued before A, so B comes first.
  UPDATE checkout_refunds SET created_at = now() - interval '10 minutes' WHERE id = test.checkout_refund(v_refund_a);
  UPDATE checkout_refunds SET created_at = now() - interval '20 minutes' WHERE id = test.checkout_refund(v_refund_b);
  UPDATE checkout_refunds SET created_at = now() - interval '30 minutes' WHERE id = test.checkout_refund(v_refund_c);

  -- ===== S2: lists the owed, unfired refunds, oldest first ===================
  -- C (no purchase) and D (tournament not cancelled) are left out.
  SELECT array_agg(checkout_refund_id ORDER BY ord) INTO v_ids
    FROM list_unfired_cancellation_refunds(c_grace, 100) WITH ORDINALITY AS l(checkout_refund_id, tournament_id, created_at, ord)
    WHERE checkout_refund_id IN (SELECT test.checkout_refund(x) FROM unnest(ARRAY[v_refund_a, v_refund_b, v_refund_c, v_refund_d]) x);
  IF v_ids IS DISTINCT FROM ARRAY[test.checkout_refund(v_refund_b), test.checkout_refund(v_refund_a)] THEN
    RAISE EXCEPTION 'S2 FAIL: listed % (expected B then A)', v_ids;
  END IF;
  IF (SELECT tournament_id FROM list_unfired_cancellation_refunds(c_grace, 100)
      WHERE checkout_refund_id = test.checkout_refund(v_refund_a)) IS DISTINCT FROM v_cancelled THEN
    RAISE EXCEPTION 'S2 FAIL: the listed row does not name its tournament';
  END IF;
  RAISE NOTICE 'S2 PASS — owed, unfired refunds are listed oldest first; no-purchase and non-cancelled are not';

  -- ===== S3: the limit caps a run =============================================
  IF (SELECT count(*) FROM list_unfired_cancellation_refunds(c_grace, 1)) <> 1 THEN
    RAISE EXCEPTION 'S3 FAIL: limit 1 returned more or fewer than one row';
  END IF;
  RAISE NOTICE 'S3 PASS — p_limit caps how many one run takes';

  -- ===== S4: a fired refund leaves the list for good =========================
  v_res := claim_refund_fire(test.checkout_refund(v_refund_b), interval '15 minutes');
  IF NOT (v_res->>'claimed')::boolean THEN
    RAISE EXCEPTION 'S4 SETUP FAIL: claim returned %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_b)) THEN
    RAISE EXCEPTION 'S4 FAIL: a claimed refund is still on the unfired list';
  END IF;
  -- Even once it is old enough to count as stuck: that is the admin re-fire's job.
  UPDATE checkout_refunds SET last_fired_at = now() - interval '1 hour' WHERE id = test.checkout_refund(v_refund_b);
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_b)) THEN
    RAISE EXCEPTION 'S4 FAIL: a stuck refund came back on the unfired list';
  END IF;
  RAISE NOTICE 'S4 PASS — once fired, a refund is never swept again';

  -- ===== S5: settled refunds are left out ====================================
  PERFORM settle_refund(test.checkout_refund(v_refund_a), 'sweep-refund-pay-a', true);
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_a)) THEN
    RAISE EXCEPTION 'S5 FAIL: a settled refund is on the unfired list';
  END IF;

  -- A refund with a CHIP refund id but no processed_at: money moved.
  UPDATE checkout_refunds SET processed_at = NULL WHERE id = test.checkout_refund(v_refund_a);
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_a)) THEN
    RAISE EXCEPTION 'S5 FAIL: a refund with a gateway_refund_id is on the unfired list';
  END IF;

  RAISE NOTICE 'S5 PASS — settled and mid-settle refunds are not swept';

  -- ===== S6: a chargeback stops a refund that hasn't been sent ==============
  v_res := record_chargeback('sweep-cb-b', 'sweep-purchase-b', v_gross);
  IF (v_res->>'booked_cents')::integer IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'S6 FAIL: a chargeback on a refund already sent should book nothing, got %', v_res;
  END IF;

  UPDATE checkout_refunds SET created_at = now() - interval '1 hour' WHERE id = test.checkout_refund(v_refund_d);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_live;
  IF NOT EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_d)) THEN
    RAISE EXCEPTION 'S6 SETUP FAIL: D''s refund should be due';
  END IF;
  v_res := record_chargeback('sweep-cb-d', 'sweep-purchase-d', v_gross);
  IF COALESCE((v_res->>'booked_cents')::integer, 0) = 0 THEN
    RAISE EXCEPTION 'S6 FAIL: a chargeback on an unsent refund should be booked, got %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_d))
     OR EXISTS (SELECT 1 FROM list_stuck_refunds(interval '15 minutes') WHERE checkout_refund_id = test.checkout_refund(v_refund_d)) THEN
    RAISE EXCEPTION 'S6 FAIL: a charged-back refund should be on neither list';
  END IF;
  IF (claim_refund_fire(test.checkout_refund(v_refund_d), interval '15 minutes')->>'reason') IS DISTINCT FROM 'charged_back'
     OR (SELECT last_fired_at FROM checkout_refunds WHERE id = test.checkout_refund(v_refund_d)) IS NOT NULL THEN
    RAISE EXCEPTION 'S6 FAIL: claiming a charged-back refund should be refused, unstamped';
  END IF;
  UPDATE tournaments SET status = 'published' WHERE id = v_live;
  IF tournament_payout_block_reason(v_live) IS DISTINCT FROM 'chargeback_open' THEN
    RAISE EXCEPTION 'S6 FAIL: the dispute, not the refund, should hold payouts, got %', tournament_payout_block_reason(v_live);
  END IF;
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_live;
  PERFORM record_chargeback_reversal('sweep-cb-d', 'sweep-purchase-d');
  IF NOT EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(c_grace, 100) WHERE checkout_refund_id = test.checkout_refund(v_refund_d)) THEN
    RAISE EXCEPTION 'S6 FAIL: once the dispute is won the refund is due again';
  END IF;
  RAISE NOTICE 'S6 PASS — a charged-back refund is never sent, and is due again if the dispute is won';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
