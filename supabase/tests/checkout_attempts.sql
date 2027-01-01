-- =============================================================================
-- Regression test: one checkout covering several registrations (#506).
--
-- A guardian (Gwen) enters herself and her two children in one tournament
-- through start_checkout, and pays once.
--
-- Covers:
--   C1  one attempt, three line items: the total is the sum of the lines, Gwen
--       is the payer on the attempt and every line, all three hold a seat
--   C2  a paid settle confirms all three and reports each once; a repeat
--       reports nothing new
--   C3  an amount that isn't the attempt's total confirms nothing
--   C4  a failed settle fails all three; a retry supersedes the attempt and
--       re-arms all three; a late paid for the superseded attempt still
--       rescues all three (real money wins)
--   C5  a 3-seat cart against 2 free seats is refused and creates nothing
--   C6  expiring one registration of a cart expires all of it, and a late paid
--       then rescues all of it
--   C7  a retry that drops a participant releases them (cancelled,
--       'checkout_superseded'), and the superseded attempt's failure can't
--       touch the live attempt
--   C8  a refund for one participant: claim_refund_fire returns that line's
--       amount, the purchase total and what was already refunded; settling it
--       leaves the other line items paid and their registrations confirmed
--   C9  the cart is refused, with nothing written, for a participant who is
--       already registered, one the payer can't act for, or a participant
--       listed twice
--   C10 organiser payout totals are the same whether three players register
--       separately or in one cart
--   C11 a free fee row in a paid cart: its line item is 0 and settles with the
--       rest
--   C12 clients can't call start_checkout or settle_checkout_attempt
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.tournament_bare(p_org uuid, p_name text, p_seats integer)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    p_seats, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id;
$$;

-- Fee rows: 1 standard RM40, 2 under-18 RM20, 3 rated under 3000 (or unrated) free.
CREATE FUNCTION pg_temp.tournament_with_fees(p_org uuid, p_name text, p_seats integer)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid := pg_temp.tournament_bare(p_org, p_name, p_seats);
BEGIN
  UPDATE tournaments SET age_cutoff = 'birthday' WHERE id = v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, max_age, max_rating)
  VALUES (v_t, 1, 'standard', 4000, NULL, NULL), (v_t, 2, 'age_based', 2000, 18, NULL), (v_t, 3, 'rating_based', 0, NULL, 3000);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.cart(p_gwen uuid, p_kid1 uuid, p_kid2 uuid)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('player_id', test.pid(p_gwen), 'entry_fee_id', 1),
    jsonb_build_object('player_id', test.pid(p_kid1), 'entry_fee_id', 2),
    jsonb_build_object('player_id', test.pid(p_kid2), 'entry_fee_id', 2)
  );
$$;

CREATE FUNCTION pg_temp.statuses(p_tournament uuid)
RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(r.status::text || COALESCE(':' || r.cancellation_reason, ''), ',' ORDER BY u.first_name)
  FROM registrations r JOIN players u ON u.id = r.player_id
  WHERE r.tournament_id = p_tournament;
$$;

DO $$
DECLARE
  v_kid_dob   date := ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '10 years')::date;
  v_org       uuid;
  v_gwen      uuid;
  v_kid1      uuid;
  v_kid2      uuid;
  v_stranger  uuid;
  v_solo      uuid;
  v_t         uuid;
  v_t2        uuid;
  v_res       jsonb;
  v_res2      jsonb;
  v_attempt   uuid;
  v_old       uuid;
  v_total     integer;
  v_std       integer;
  v_jun       integer;
  v_count     integer;
  v_row       record;
  v_text      text;
  v_ids       uuid[];
  v_refund    integer;
  v_sum_cart  bigint;
  v_sum_solo  bigint;
BEGIN
  -- ---- fixtures -----------------------------------------------------------
  v_org := test.organization('CHECKOUT ATTEMPTS ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_gwen := test.account('cart-gwen@test.local', 'Gwen', 'Guardian', gen_random_uuid());
  v_stranger := test.account('cart-stranger@test.local', 'Stan', 'Stranger', gen_random_uuid());
  v_solo := test.account('cart-solo@test.local', 'Sol', 'Solo', gen_random_uuid());
  v_kid1 := test.dependent('Kai', 'Kid');
  v_kid2 := test.dependent('Lia', 'Kid');
  UPDATE player_details d SET date_of_birth = v.date_of_birth
    FROM (VALUES
      (v_gwen, NULL),
      (v_stranger, NULL),
      (v_solo, NULL),
      (v_kid1, v_kid_dob),
      (v_kid2, v_kid_dob)
    ) AS v(user_id, date_of_birth)
    WHERE d.player_id = test.pid(v.user_id) AND v.date_of_birth IS NOT NULL;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship,
                             basis, authorisation_method)
  VALUES (v_gwen, test.pid(v_kid1), 'parent', 'minor', NULL),
    (v_gwen, test.pid(v_kid2), 'parent', 'minor', NULL);

  v_t := pg_temp.tournament_with_fees(v_org, 'CART T1', 100);
  SELECT gross_amount_cents INTO v_std
    FROM tournament_details d, compute_registration_amounts(4000, d.commission_rate, d.commission_min_cents) WHERE d.tournament_id = v_t;
  SELECT gross_amount_cents INTO v_jun
    FROM tournament_details d, compute_registration_amounts(2000, d.commission_rate, d.commission_min_cents) WHERE d.tournament_id = v_t;

  -- ===== C1 ===============================================================
  v_res := start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  v_total := v_std + 2 * v_jun;

  IF (v_res->>'total_gross_cents')::integer <> v_total
     OR (SELECT total_gross_cents FROM checkout_attempts WHERE id = v_attempt) <> v_total THEN
    RAISE EXCEPTION 'C1 FAIL: total % (expected %)', v_res->>'total_gross_cents', v_total;
  END IF;
  IF jsonb_array_length(v_res->'items') <> 3
     OR (v_res->'items'->0->>'player_id')::uuid <> test.pid(v_gwen)
     OR (v_res->'items'->1->>'gross_amount_cents')::integer <> v_jun THEN
    RAISE EXCEPTION 'C1 FAIL: items not returned in order: %', v_res->'items';
  END IF;
  SELECT count(*) INTO v_count FROM test.payment_lines
    WHERE checkout_attempt_id = v_attempt AND user_id = v_gwen AND status = 'pending';
  IF v_count <> 3 OR (SELECT payer_user_id FROM checkout_attempts WHERE id = v_attempt) <> v_gwen THEN
    RAISE EXCEPTION 'C1 FAIL: % line items paid by Gwen', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM registrations r JOIN payments p ON p.id = r.current_payment_id
    WHERE r.tournament_id = v_t AND r.status = 'pending_payment' AND p.checkout_attempt_id = v_attempt;
  IF v_count <> 3 OR count_taken_seats(v_t) <> 3 THEN
    RAISE EXCEPTION 'C1 FAIL: % registrations on the attempt, % seats taken', v_count, count_taken_seats(v_t);
  END IF;
  RAISE NOTICE 'C1 PASS — one attempt, three line items, total %', v_total;

  -- ===== C3 (before paying) ===============================================
  v_res2 := settle_checkout_attempt(v_attempt, true, v_total - 1, 'fpx_b2c');
  IF NOT (v_res2->>'amount_mismatch')::boolean
     OR jsonb_array_length(v_res2->'newly_confirmed') <> 0
     OR pg_temp.statuses(v_t) <> 'pending_payment,pending_payment,pending_payment' THEN
    RAISE EXCEPTION 'C3 FAIL: a short payment changed something: % / %', v_res2, pg_temp.statuses(v_t);
  END IF;
  RAISE NOTICE 'C3 PASS — an amount that isn''t the total confirms nothing';

  -- ===== C2 ===============================================================
  v_res2 := settle_checkout_attempt(v_attempt, true, v_total, 'fpx_b2c');
  IF (v_res2->>'amount_mismatch')::boolean
     OR jsonb_array_length(v_res2->'newly_confirmed') <> 3
     OR pg_temp.statuses(v_t) <> 'confirmed,confirmed,confirmed' THEN
    RAISE EXCEPTION 'C2 FAIL: paid settle: % / %', v_res2, pg_temp.statuses(v_t);
  END IF;
  IF EXISTS (SELECT 1 FROM test.payment_lines WHERE checkout_attempt_id = v_attempt
               AND (status <> 'paid' OR payment_method <> 'fpx_b2c'))
     OR (SELECT status FROM checkout_attempts WHERE id = v_attempt) <> 'paid' THEN
    RAISE EXCEPTION 'C2 FAIL: attempt or line items not paid';
  END IF;
  v_res2 := settle_checkout_attempt(v_attempt, true, v_total, 'fpx_b2c');
  IF NOT (v_res2->>'already_processed')::boolean OR jsonb_array_length(v_res2->'newly_confirmed') <> 0 THEN
    RAISE EXCEPTION 'C2 FAIL: a repeat paid reported %', v_res2;
  END IF;
  RAISE NOTICE 'C2 PASS — one paid settle confirms all three, once';

  -- ===== C9 ===============================================================
  BEGIN
    PERFORM start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
    RAISE EXCEPTION 'C9 FAIL: a cart of registered players was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'ALREADY_REGISTERED:%' THEN RAISE; END IF;
  END;

  v_t2 := pg_temp.tournament_with_fees(v_org, 'CART T2', 100);
  BEGIN
    PERFORM start_checkout(v_stranger, v_t2, pg_temp.cart(v_stranger, v_kid1, v_kid2));
    RAISE EXCEPTION 'C9 FAIL: a stranger registered Gwen''s children';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'NOT_GUARDIAN:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM start_checkout(v_gwen, v_t2, jsonb_build_array(
      jsonb_build_object('player_id', test.pid(v_kid1), 'entry_fee_id', 2),
      jsonb_build_object('player_id', test.pid(v_kid1), 'entry_fee_id', 2)));
    RAISE EXCEPTION 'C9 FAIL: a participant listed twice was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVALID_CART:%' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM registrations WHERE tournament_id = v_t2)
     OR EXISTS (SELECT 1 FROM checkout_attempts WHERE tournament_id = v_t2) THEN
    RAISE EXCEPTION 'C9 FAIL: a refused cart left rows behind';
  END IF;
  RAISE NOTICE 'C9 PASS — refused carts write nothing';

  -- ===== C4 ===============================================================
  v_res := start_checkout(v_gwen, v_t2, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  v_old := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET gateway_transaction_id = 'cart-purchase-old' WHERE id = v_old;
  PERFORM settle_checkout_attempt(v_old, false);
  IF pg_temp.statuses(v_t2) <> 'cancelled:payment_failed,cancelled:payment_failed,cancelled:payment_failed' THEN
    RAISE EXCEPTION 'C4 FAIL: a declined cart left %', pg_temp.statuses(v_t2);
  END IF;

  v_res := start_checkout(v_gwen, v_t2, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  IF pg_temp.statuses(v_t2) <> 'pending_payment,pending_payment,pending_payment'
     OR (SELECT count(*) FROM registrations r JOIN payments p ON p.id = r.current_payment_id
          WHERE r.tournament_id = v_t2 AND p.checkout_attempt_id = v_attempt) <> 3 THEN
    RAISE EXCEPTION 'C4 FAIL: the retry didn''t re-arm all three: %', pg_temp.statuses(v_t2);
  END IF;
  IF v_res->'superseded_purchase_ids' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'C4 FAIL: a failed attempt was reported as superseded: %', v_res->'superseded_purchase_ids';
  END IF;

  v_res2 := settle_checkout_attempt(v_old, true, v_total, 'visa');
  IF jsonb_array_length(v_res2->'newly_confirmed') <> 3
     OR pg_temp.statuses(v_t2) <> 'confirmed,confirmed,confirmed' THEN
    RAISE EXCEPTION 'C4 FAIL: a late paid didn''t rescue all three: % / %', v_res2, pg_temp.statuses(v_t2);
  END IF;
  IF (SELECT count(*) FROM registrations r JOIN payments p ON p.id = r.current_payment_id
       WHERE r.tournament_id = v_t2 AND p.checkout_attempt_id = v_old) <> 3 THEN
    RAISE EXCEPTION 'C4 FAIL: rescued registrations don''t point at the paid attempt';
  END IF;
  RAISE NOTICE 'C4 PASS — decline, retry, and a late paid on the old attempt rescues all three';

  -- ===== C5 ===============================================================
  v_t := pg_temp.tournament_with_fees(v_org, 'CART T3', 3);
  PERFORM test.create_registration_with_payment(test.pid(v_solo), v_t, 'standard', 4000);
  BEGIN
    PERFORM start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
    RAISE EXCEPTION 'C5 FAIL: a 3-seat cart fitted into 2 seats';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'Tournament is full%' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM registrations WHERE tournament_id = v_t) <> 1
     OR (SELECT count(*) FROM checkout_attempts WHERE tournament_id = v_t) <> 1 THEN
    RAISE EXCEPTION 'C5 FAIL: the refused cart left rows behind';
  END IF;
  v_res := start_checkout(v_gwen, v_t, jsonb_build_array(
    jsonb_build_object('player_id', test.pid(v_kid1), 'entry_fee_id', 2),
    jsonb_build_object('player_id', test.pid(v_kid2), 'entry_fee_id', 2)));
  IF count_taken_seats(v_t) <> 3 THEN
    RAISE EXCEPTION 'C5 FAIL: the 2-seat cart didn''t fit (% seats taken)', count_taken_seats(v_t);
  END IF;
  RAISE NOTICE 'C5 PASS — a cart that doesn''t fit creates nothing; one that does, fits';

  -- ===== C6 ===============================================================
  v_t := pg_temp.tournament_with_fees(v_org, 'CART T4', 100);
  v_res := start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  PERFORM test.lapse_holds(v_t);
  SELECT array_agg(e.registration_id) INTO v_ids
    FROM expire_stale_pending_payments(
           p_registration_id => (v_res->'items'->1->>'registration_id')::uuid) e;
  IF cardinality(v_ids) <> 3
     OR pg_temp.statuses(v_t) <> 'cancelled:payment_expired,cancelled:payment_expired,cancelled:payment_expired' THEN
    RAISE EXCEPTION 'C6 FAIL: expiring one registration of the cart expired % (%)', cardinality(v_ids), pg_temp.statuses(v_t);
  END IF;
  IF EXISTS (SELECT 1 FROM test.payment_lines WHERE checkout_attempt_id = v_attempt AND status <> 'pending') THEN
    RAISE EXCEPTION 'C6 FAIL: expiry touched the line items';
  END IF;
  v_res2 := settle_checkout_attempt(v_attempt, true, v_total);
  IF jsonb_array_length(v_res2->'newly_confirmed') <> 3
     OR pg_temp.statuses(v_t) <> 'confirmed,confirmed,confirmed'
     OR EXISTS (SELECT 1 FROM registrations WHERE tournament_id = v_t AND cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'C6 FAIL: a late paid didn''t rescue the expired cart: %', pg_temp.statuses(v_t);
  END IF;
  RAISE NOTICE 'C6 PASS — a cart expires as a unit and a late paid rescues it';

  -- ===== C7 ===============================================================
  v_t := pg_temp.tournament_with_fees(v_org, 'CART T5', 100);
  v_res := start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  v_old := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET gateway_transaction_id = 'cart-purchase-c7' WHERE id = v_old;
  v_res := start_checkout(v_gwen, v_t, jsonb_build_array(
    jsonb_build_object('player_id', test.pid(v_gwen), 'entry_fee_id', 1),
    jsonb_build_object('player_id', test.pid(v_kid1), 'entry_fee_id', 2)));
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  IF v_res->'superseded_purchase_ids' <> '["cart-purchase-c7"]'::jsonb THEN
    RAISE EXCEPTION 'C7 FAIL: superseded purchases %', v_res->'superseded_purchase_ids';
  END IF;
  SELECT status, cancellation_reason INTO v_row FROM registrations WHERE tournament_id = v_t AND player_id = test.pid(v_kid2);
  IF v_row.status <> 'cancelled' OR v_row.cancellation_reason <> 'checkout_superseded' THEN
    RAISE EXCEPTION 'C7 FAIL: the dropped participant is % (%)', v_row.status, v_row.cancellation_reason;
  END IF;
  IF (SELECT status FROM checkout_attempts WHERE id = v_old) <> 'failed'
     OR EXISTS (SELECT 1 FROM test.payment_lines WHERE checkout_attempt_id = v_old AND status <> 'failed') THEN
    RAISE EXCEPTION 'C7 FAIL: the old attempt wasn''t superseded';
  END IF;
  PERFORM settle_checkout_attempt(v_old, false);
  IF pg_temp.statuses(v_t) <> 'pending_payment,pending_payment,cancelled:checkout_superseded'
     OR (SELECT status FROM checkout_attempts WHERE id = v_attempt) <> 'pending' THEN
    RAISE EXCEPTION 'C7 FAIL: the old attempt''s failure reached the live one: %', pg_temp.statuses(v_t);
  END IF;
  RAISE NOTICE 'C7 PASS — a dropped participant is released; the old attempt can''t fail the new one';

  -- ===== C8 ===============================================================
  v_t := pg_temp.tournament_with_fees(v_org, 'CART T6', 100);
  v_res := start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET gateway_transaction_id = 'cart-purchase-c8' WHERE id = v_attempt;
  PERFORM settle_checkout_attempt(v_attempt, true, v_total, 'fpx_b2c');
  INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES ((v_res->'items'->1->>'registration_id')::uuid, (SELECT current_payment_id FROM registrations WHERE id = (v_res->'items'->1->>'registration_id')::uuid), 'tournament_cancelled')
    RETURNING id INTO v_refund;

  v_res2 := claim_refund_fire(test.checkout_refund(v_refund), interval '30 minutes');
  IF NOT (v_res2->>'claimed')::boolean
     OR v_res2->>'original_gateway_transaction_id' <> 'cart-purchase-c8'
     OR (v_res2->>'refund_amount_cents')::integer <> v_jun
     OR (v_res2->>'purchase_total_cents')::integer <> v_total
     OR (v_res2->>'already_refunded_cents')::integer <> 0 THEN
    RAISE EXCEPTION 'C8 FAIL: claim returned %', v_res2;
  END IF;
  PERFORM settle_refund(test.checkout_refund(v_refund), 'cart-refund-1', true);
  IF pg_temp.statuses(v_t) <> 'confirmed,confirmed,confirmed'
     OR (SELECT count(*) FROM test.payment_lines WHERE checkout_attempt_id = v_attempt AND status = 'paid') <> 3
     OR (SELECT count(*) FROM ledger l JOIN refunds rf ON rf.id = l.refund_id
           WHERE rf.registration_id = (v_res->'items'->1->>'registration_id')::uuid) <> 1
     OR EXISTS (SELECT 1 FROM ledger l JOIN refunds rf ON rf.id = l.refund_id
                 WHERE l.tournament_id = v_t
                   AND rf.registration_id <> (v_res->'items'->1->>'registration_id')::uuid) THEN
    RAISE EXCEPTION 'C8 FAIL: one refund disturbed the other line items';
  END IF;

  INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES ((v_res->'items'->2->>'registration_id')::uuid, (SELECT current_payment_id FROM registrations WHERE id = (v_res->'items'->2->>'registration_id')::uuid), 'tournament_cancelled')
    RETURNING id INTO v_refund;
  v_res2 := claim_refund_fire(test.checkout_refund(v_refund), interval '30 minutes');
  IF (v_res2->>'already_refunded_cents')::integer <> v_jun THEN
    RAISE EXCEPTION 'C8 FAIL: the second claim saw % already refunded (expected %)', v_res2->>'already_refunded_cents', v_jun;
  END IF;
  RAISE NOTICE 'C8 PASS — a refund returns one participant''s line only';

  -- ===== C10 ==============================================================
  v_t := pg_temp.tournament_with_fees(v_org, 'CART T7', 100);
  v_res := start_checkout(v_gwen, v_t, pg_temp.cart(v_gwen, v_kid1, v_kid2));
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, v_total);
  v_t2 := pg_temp.tournament_with_fees(v_org, 'CART T8', 100);
  v_res := test.create_registration_with_payment(test.pid(v_gwen), v_t2, 'standard', 4000);
  PERFORM test.settle_registration_payment((v_res->>'payment_id')::bigint, true, v_std);
  v_res := test.create_registration_with_payment(test.pid(v_kid1), v_t2, 'age_based', 2000, v_gwen);
  PERFORM test.settle_registration_payment((v_res->>'payment_id')::bigint, true, v_jun);
  v_res := test.create_registration_with_payment(test.pid(v_kid2), v_t2, 'age_based', 2000, v_gwen);
  PERFORM test.settle_registration_payment((v_res->>'payment_id')::bigint, true, v_jun);
  SELECT net_payout_cents INTO v_sum_cart FROM tournament_payout_summary WHERE tournament_id = v_t;
  SELECT net_payout_cents INTO v_sum_solo FROM tournament_payout_summary WHERE tournament_id = v_t2;
  IF v_sum_cart IS DISTINCT FROM v_sum_solo OR v_sum_cart IS NULL THEN
    RAISE EXCEPTION 'C10 FAIL: cart payout % vs separate %', v_sum_cart, v_sum_solo;
  END IF;
  RAISE NOTICE 'C10 PASS — payout % either way', v_sum_cart;

  -- ===== C11 ==============================================================
  v_t := pg_temp.tournament_with_fees(v_org, 'CART T9', 100);
  v_res := start_checkout(v_gwen, v_t, jsonb_build_array(
    jsonb_build_object('player_id', test.pid(v_gwen), 'entry_fee_id', 3),
    jsonb_build_object('player_id', test.pid(v_kid1), 'entry_fee_id', 2)));
  IF (v_res->'items'->0->>'gross_amount_cents')::integer <> 0
     OR (v_res->>'total_gross_cents')::integer <> v_jun THEN
    RAISE EXCEPTION 'C11 FAIL: free line % / total %', v_res->'items'->0, v_res->>'total_gross_cents';
  END IF;
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, v_jun);
  IF pg_temp.statuses(v_t) <> 'confirmed,confirmed' THEN
    RAISE EXCEPTION 'C11 FAIL: %', pg_temp.statuses(v_t);
  END IF;
  RAISE NOTICE 'C11 PASS — a free line settles with the paid ones';

  -- ===== C12 ==============================================================
  FOREACH v_text IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_text, 'start_checkout(uuid, uuid, jsonb, integer)', 'EXECUTE')
       OR has_function_privilege(v_text, 'settle_checkout_attempt(uuid, boolean, integer, varchar, integer)', 'EXECUTE') THEN
      RAISE EXCEPTION 'C12 FAIL: % can call the checkout functions', v_text;
    END IF;
  END LOOP;
  RAISE NOTICE 'C12 PASS — the checkout functions are server-only';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
