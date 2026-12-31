-- =============================================================================
-- Refunds issued from the CHIP dashboard (#498, in
-- 006_payment_functions.sql):
--   O1  an unknown purchase records nothing
--   O2  a single-line purchase refunded in full: one refunds row (reason
--       gateway_dashboard, settled, CHIP refund id, on the line) and its refund
--       entry on the ledger; the summary reverses it; the same CHIP refund id
--       again records nothing
--   O3  one line's amount on a multi-line purchase refunds one line; the
--       rest of the purchase, refunded later, refunds the line that's left
--   O4  a whole multi-line purchase at once: every line, each refunds row with
--       the CHIP refund id and on its own line, a refund entry for each
--   O5  an amount that matches no line or total books nothing, and reports
--       what was still refundable; a line with a live refund isn't refundable
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.paid_registration(p_user uuid, p_t uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb;
  v_pay bigint;
BEGIN
  v_res := test.create_registration_with_payment(test.pid(p_user), p_t, 'standard', 10000);
  v_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay, true, (SELECT gross_amount_cents FROM payments WHERE id = v_pay), 'fpx_b2c');
  RETURN v_res;
END $$;

CREATE FUNCTION pg_temp.cart(p_t uuid, p_users uuid[], p_purchase text) RETURNS uuid[]
LANGUAGE plpgsql AS $$
DECLARE
  v_attempt uuid;
  v_regs    uuid[] := '{}';
  v_res     jsonb;
  v_user    uuid;
BEGIN
  FOREACH v_user IN ARRAY p_users LOOP
    v_res := pg_temp.paid_registration(v_user, p_t);
    v_regs := v_regs || (v_res->>'registration_id')::uuid;
    IF v_attempt IS NULL THEN
      v_attempt := (v_res->>'checkout_attempt_id')::uuid;
    ELSE
      UPDATE payments SET checkout_attempt_id = v_attempt WHERE id = (v_res->>'payment_id')::bigint;
    END IF;
  END LOOP;
  UPDATE checkout_attempts SET gateway_transaction_id = p_purchase WHERE id = v_attempt;
  RETURN v_regs;
END $$;

CREATE FUNCTION pg_temp.user(p_email text) RETURNS uuid
LANGUAGE sql AS $$
  SELECT test.account(p_email, 'O', 'B');
$$;

DO $$
DECLARE
  v_org     uuid;
  v_t       uuid;
  v_regs    uuid[];
  v_res     jsonb;
  v_refund  refunds;
  v_count   integer;
  v_summary tournament_payout_summary%ROWTYPE;
  v_gross   integer;
BEGIN
  v_org := test.organization('OOB ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'OOB T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;

  -- ===== O1 ==================================================================
  v_res := record_out_of_band_refund('oob-nobody', 'oob-refund-0', 10000);
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'unknown_purchase' THEN
    RAISE EXCEPTION 'O1 FAIL: got %', v_res;
  END IF;

  -- ===== O2 ==================================================================
  v_regs := pg_temp.cart(v_t, ARRAY[pg_temp.user('oob-a@test.local')], 'oob-purchase-single');
  SELECT gross_amount_cents INTO v_gross FROM payments WHERE registration_id = v_regs[1];

  v_res := record_out_of_band_refund('oob-purchase-single', 'oob-refund-1', v_gross);
  IF NOT (v_res->>'recorded')::boolean OR v_res->'registration_ids' <> to_jsonb(v_regs) THEN
    RAISE EXCEPTION 'O2 FAIL: the line is refunded, got %', v_res;
  END IF;
  SELECT * INTO v_refund FROM refunds WHERE registration_id = v_regs[1];
  IF v_refund.reason <> 'gateway_dashboard' OR NOT EXISTS (
       SELECT 1 FROM checkout_refunds WHERE id = v_refund.checkout_refund_id
         AND processed_at IS NOT NULL AND gateway_refund_id = 'oob-refund-1')
     OR v_refund.payment_id IS DISTINCT FROM (SELECT current_payment_id FROM registrations WHERE id = v_regs[1]) THEN
    RAISE EXCEPTION 'O2 FAIL: refunds row shape %', row_to_json(v_refund);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM ledger
    WHERE refund_id = v_refund.id AND type = 'refund' AND amount_cents = -v_gross
      AND payment_id = v_refund.payment_id
  ) THEN
    RAISE EXCEPTION 'O2 FAIL: the refund entry is booked on the ledger';
  END IF;
  SELECT * INTO v_summary FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_summary.total_refunded_cents <> v_gross OR v_summary.net_payout_cents <> 0 THEN
    RAISE EXCEPTION 'O2 FAIL: the summary reverses the refunded registration, got refunded % net %',
      v_summary.total_refunded_cents, v_summary.net_payout_cents;
  END IF;
  v_res := record_out_of_band_refund('oob-purchase-single', 'oob-refund-1', v_gross);
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'already_recorded' THEN
    RAISE EXCEPTION 'O2 FAIL: the same CHIP refund records nothing more, got %', v_res;
  END IF;

  -- ===== O3 ==================================================================
  v_regs := pg_temp.cart(v_t, ARRAY[pg_temp.user('oob-b@test.local'), pg_temp.user('oob-c@test.local')], 'oob-purchase-pair');
  v_res := record_out_of_band_refund('oob-purchase-pair', 'oob-refund-2', v_gross);
  IF NOT (v_res->>'recorded')::boolean OR jsonb_array_length(v_res->'registration_ids') <> 1
     OR NOT ((v_res->'registration_ids'->>0)::uuid = ANY (v_regs)) THEN
    RAISE EXCEPTION 'O3 FAIL: one line''s amount refunds one line, got %', v_res;
  END IF;
  v_res := record_out_of_band_refund('oob-purchase-pair', 'oob-refund-3', v_gross);
  IF NOT (v_res->>'recorded')::boolean OR jsonb_array_length(v_res->'registration_ids') <> 1 THEN
    RAISE EXCEPTION 'O3 FAIL: then the line left, got %', v_res;
  END IF;
  SELECT count(*) INTO v_count FROM refunds rf JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
    WHERE rf.registration_id = ANY (v_regs) AND cr.processed_at IS NOT NULL;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'O3 FAIL: both lines are refunded once each, got %', v_count;
  END IF;

  -- ===== O4 ==================================================================
  v_regs := pg_temp.cart(
    v_t,
    ARRAY[pg_temp.user('oob-d@test.local'), pg_temp.user('oob-e@test.local'), pg_temp.user('oob-f@test.local')],
    'oob-purchase-trio'
  );
  v_res := record_out_of_band_refund('oob-purchase-trio', 'oob-refund-4', v_gross * 3);
  IF NOT (v_res->>'recorded')::boolean OR jsonb_array_length(v_res->'registration_ids') <> 3 THEN
    RAISE EXCEPTION 'O4 FAIL: the whole purchase refunds every line, got %', v_res;
  END IF;
  SELECT count(*) INTO v_count FROM refunds rf JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
    WHERE rf.registration_id = ANY (v_regs) AND cr.gateway_refund_id = 'oob-refund-4' AND cr.processed_at IS NOT NULL;
  IF v_count <> 3 OR (SELECT count(*) FROM checkout_refunds WHERE gateway_refund_id = 'oob-refund-4') <> 1 THEN
    RAISE EXCEPTION 'O4 FAIL: the lines share one checkout refund with the CHIP refund id, got %', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM ledger l JOIN refunds rf ON rf.id = l.refund_id
    WHERE rf.registration_id = ANY (v_regs) AND l.type = 'refund' AND l.amount_cents = -v_gross;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'O4 FAIL: a refund entry per line, got %', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM refunds rf JOIN payments p ON p.id = rf.payment_id
    WHERE rf.registration_id = ANY (v_regs) AND p.registration_id = rf.registration_id;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'O4 FAIL: every refunds row is on its own line, got %', v_count;
  END IF;

  -- ===== O5 ==================================================================
  v_regs := pg_temp.cart(v_t, ARRAY[pg_temp.user('oob-g@test.local'), pg_temp.user('oob-h@test.local')], 'oob-purchase-partial');
  v_res := record_out_of_band_refund('oob-purchase-partial', 'oob-refund-5', 2500);
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'unmatched'
     OR (v_res->>'refundable_cents')::integer <> v_gross * 2 THEN
    RAISE EXCEPTION 'O5 FAIL: a partial refund books nothing, got %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM refunds WHERE registration_id = ANY (v_regs)) THEN
    RAISE EXCEPTION 'O5 FAIL: nothing was booked';
  END IF;

  INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES (v_regs[1], (SELECT current_payment_id FROM registrations WHERE id = v_regs[1]), 'tournament_cancelled');
  v_res := record_out_of_band_refund('oob-purchase-partial', 'oob-refund-6', v_gross * 2);
  IF (v_res->>'recorded')::boolean OR (v_res->>'refundable_cents')::integer <> v_gross THEN
    RAISE EXCEPTION 'O5 FAIL: a line with a live refund isn''t refundable, got %', v_res;
  END IF;

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
