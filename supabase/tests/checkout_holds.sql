-- =============================================================================
-- Regression test: checkout holds, re-checks under the lock and late payments
-- (#1003).
--
-- Covers:
--   H1  a seat is held until the attempt's due_at; a retry keeps
--       created_at and returns the new due_at; once due_at passes the seat
--       is free and the expiry sweep cancels the registration
--   H2  a draft refuses a registration (TOURNAMENT_NOT_OPEN); a published
--       tournament with no max_participants is never full, in start_checkout
--       and in assert_tournament_capacity
--   H3  start_checkout refuses once a cancellation or an early close has
--       committed
--   H4  schedules need both dates: items are refused while a date is NULL,
--       clearing a date deletes them, and setting a first date works
--   H5  a late paid on a cancelled tournament confirms and queues a
--       'tournament_cancelled' refund
--   H6  a late paid during a reschedule's choice window, from a checkout
--       started before the approval, opens a choice; one started after doesn't
--   H7  a paid line whose registration is already confirmed on another payment
--       returns duplicate_payment, changes nothing about the registration and
--       queues a refund of the second line, which the sweep sends; the payout
--       waits for it, and the organizer is owed one entry again once it settles
--       (#1006)
--   H8  a tournament cancelled after that refunds the entry's own line too, and
--       each CHIP refund id settles its own line
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_seats integer)
RETURNS uuid LANGUAGE sql AS $$
  WITH t AS (INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    p_seats, 'published', 't-' || gen_random_uuid(), now(), now() + interval '20 days'
  ) RETURNING id),
  f AS (INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
        SELECT id, 1, 'standard', 4000 FROM t)
  SELECT id FROM t;
$$;

CREATE FUNCTION pg_temp.draft(p_org uuid, p_start date)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO tournaments (organization_id, name, start_date, end_date, status)
  VALUES (p_org, 'DRAFT', p_start, p_start + 1, 'draft')
  RETURNING id;
$$;

CREATE FUNCTION pg_temp.line(p_user uuid)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'player_id', test.pid(p_user), 'entry_fee_id', 1));
$$;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

DO $$
DECLARE
  v_org      uuid;
  v_owner    uuid;
  v_p        uuid[];
  v_t        uuid;
  v_d        uuid;
  v_res      jsonb;
  v_res2     jsonb;
  v_reg      uuid;
  v_reg2     uuid;
  v_attempt  uuid;
  v_attempt2 uuid;
  v_first    timestamptz;
  v_due      timestamptz;
  v_err      text;
  v_n        integer;
  v_status   text;
  v_req      integer;
  v_pay      bigint;
  v_line2    bigint;
  v_refund   integer;
BEGIN
  v_owner := test.account('ch-owner@test.local', 'O', 'T');
  SELECT array_agg(test.account(format('ch-player-%s@test.local', i), 'P' || i, 'T') ORDER BY i)
    INTO v_p FROM generate_series(1, 8) i;
  v_org := test.organization('CH ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  UPDATE organizations SET email = 'ch-org@test.local' WHERE id = v_org;
  INSERT INTO organizer_agreement_acceptances (organization_id, version) VALUES (v_org, current_organizer_agreement_version());
  PERFORM test.grant(v_owner, 'owner', v_org);

  -- ===== H1: the hold is the attempt's due_at ================================
  v_t := pg_temp.tournament(v_org, 'CH HOLD', 1);
  v_res := start_checkout(v_p[1], v_t, pg_temp.line(v_p[1]));
  v_reg := (v_res->'items'->0->>'registration_id')::uuid;
  SELECT due_at INTO v_due FROM checkout_attempts WHERE id = (v_res->>'checkout_attempt_id')::uuid;
  IF (v_res->>'due_at')::timestamptz IS DISTINCT FROM v_due
     OR v_due <> now() + checkout_hold_interval() THEN
    RAISE EXCEPTION 'H1 FAIL: due_at returned % stored %', v_res->>'due_at', v_due;
  END IF;
  IF count_taken_seats(v_t) <> 1 THEN
    RAISE EXCEPTION 'H1 FAIL: a live hold must take the seat';
  END IF;
  v_err := pg_temp.error_of(format('SELECT start_checkout(%L, %L, %L)', v_p[2], v_t, pg_temp.line(v_p[2])));
  IF v_err IS NULL OR v_err NOT LIKE 'P0001 %full%' THEN
    RAISE EXCEPTION 'H1 FAIL: a second player while the seat is held gave %', COALESCE(v_err, 'no error');
  END IF;

  UPDATE registrations SET created_at = now() - interval '1 hour' WHERE id = v_reg
    RETURNING created_at INTO v_first;
  v_res := start_checkout(v_p[1], v_t, pg_temp.line(v_p[1]));
  IF (v_res->'items'->0->>'registration_id')::uuid <> v_reg
     OR (SELECT created_at FROM registrations WHERE id = v_reg) <> v_first THEN
    RAISE EXCEPTION 'H1 FAIL: a retry must keep created_at';
  END IF;

  PERFORM test.lapse_hold(v_reg);
  IF count_taken_seats(v_t) <> 0 THEN
    RAISE EXCEPTION 'H1 FAIL: a hold past its due_at must free the seat';
  END IF;
  SELECT count(*) INTO v_n FROM expire_stale_pending_payments(p_tournament_id => v_t);
  SELECT status::text INTO v_status FROM registrations WHERE id = v_reg;
  IF v_n <> 1 OR v_status <> 'cancelled' THEN
    RAISE EXCEPTION 'H1 FAIL: the sweep expired % row(s), status %', v_n, v_status;
  END IF;
  PERFORM start_checkout(v_p[2], v_t, pg_temp.line(v_p[2]));
  RAISE NOTICE 'H1 PASS — a seat is held until due_at, a retry keeps created_at, a lapsed hold frees the seat';

  -- ===== H2: no limit, never full ============================================
  v_d := pg_temp.draft(v_org, current_date + 40);
  v_err := pg_temp.error_of(format('SELECT start_checkout(%L, %L, %L)', v_p[1], v_d, pg_temp.line(v_p[1])));
  IF v_err IS NULL OR v_err NOT LIKE 'P0001 TOURNAMENT_NOT_OPEN:%' THEN
    RAISE EXCEPTION 'H2 FAIL: start_checkout on a draft gave %', COALESCE(v_err, 'no error');
  END IF;
  v_t := pg_temp.tournament(v_org, 'CH UNLIMITED', NULL);
  IF (SELECT max_participants FROM tournaments WHERE id = v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'H2 FAIL: the fixture has a limit';
  END IF;
  PERFORM start_checkout(v_p[1], v_t, pg_temp.line(v_p[1]));
  PERFORM start_checkout(v_p[2], v_t, pg_temp.line(v_p[2]));
  PERFORM assert_tournament_capacity(v_t);
  IF count_taken_seats(v_t) <> 2 THEN
    RAISE EXCEPTION 'H2 FAIL: expected 2 seats taken, counted %', count_taken_seats(v_t);
  END IF;
  RAISE NOTICE 'H2 PASS — a draft refuses registrations; with no limit a tournament is never full';

  -- ===== H3: re-checked under the lock =======================================
  v_t := pg_temp.tournament(v_org, 'CH CLOSED', 10);
  UPDATE tournaments SET registration_closed_at = now() WHERE id = v_t;
  v_err := pg_temp.error_of(format('SELECT start_checkout(%L, %L, %L)', v_p[1], v_t, pg_temp.line(v_p[1])));
  IF v_err IS NULL OR v_err NOT LIKE 'P0001 TOURNAMENT_NOT_OPEN:%' THEN
    RAISE EXCEPTION 'H3 FAIL: start_checkout after an early close gave %', COALESCE(v_err, 'no error');
  END IF;
  v_t := pg_temp.tournament(v_org, 'CH CANCELLED', 10);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  v_err := pg_temp.error_of(format('SELECT start_checkout(%L, %L, %L)', v_p[1], v_t, pg_temp.line(v_p[1])));
  IF v_err IS NULL OR v_err NOT LIKE 'P0001 TOURNAMENT_NOT_OPEN:%' THEN
    RAISE EXCEPTION 'H3 FAIL: start_checkout after a cancellation gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'H3 PASS — start_checkout refuses a closed or cancelled tournament';

  -- ===== H4: schedules need both dates =======================================
  v_d := pg_temp.draft(v_org, current_date + 40);
  PERFORM replace_tournament_schedule(v_d, v_owner, jsonb_build_array(jsonb_build_object(
    'title', 'Round 1',
    'starts_at', (current_date + 40)::timestamp + interval '9 hours',
    'ends_at',   (current_date + 40)::timestamp + interval '12 hours')));
  UPDATE tournaments SET start_date = NULL WHERE id = v_d;
  SELECT count(*) INTO v_n FROM tournament_schedules WHERE tournament_id = v_d;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'H4 FAIL: clearing the start date left % item(s)', v_n;
  END IF;
  v_err := pg_temp.error_of(format($q$SELECT replace_tournament_schedule(%L, %L, '[{"title": "R1", "starts_at": "2030-01-01T09:00:00Z", "ends_at": "2030-01-01T12:00:00Z"}]')$q$, v_d, v_owner));
  IF v_err IS NULL OR v_err NOT LIKE 'P0001 SCHEDULE_INVALID: outside_dates%' THEN
    RAISE EXCEPTION 'H4 FAIL: items on a tournament with no start date gave %', COALESCE(v_err, 'no error');
  END IF;
  UPDATE tournaments SET start_date = current_date + 41 WHERE id = v_d;
  RAISE NOTICE 'H4 PASS — items need both dates, clearing one deletes them, a first date is accepted';

  -- ===== H5: late paid on a cancelled tournament =============================
  v_t := pg_temp.tournament(v_org, 'CH LATE CANCEL', 10);
  v_res := start_checkout(v_p[3], v_t, pg_temp.line(v_p[3]));
  v_reg := (v_res->'items'->0->>'registration_id')::uuid;
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  v_res := settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, 4000);
  SELECT status::text INTO v_status FROM registrations WHERE id = v_reg;
  IF v_status <> 'confirmed' OR NOT (v_res->'refund_queued') ? v_reg::text THEN
    RAISE EXCEPTION 'H5 FAIL: status %, result %', v_status, v_res;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM refunds rf JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id JOIN payments p ON p.id = (SELECT current_payment_id FROM registrations WHERE id = v_reg)
    WHERE rf.registration_id = v_reg AND rf.reason = 'tournament_cancelled'
      AND rf.payment_id = p.id AND p.gross_amount_cents > 0 AND cr.processed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'H5 FAIL: no tournament_cancelled refund for the full amount';
  END IF;
  RAISE NOTICE 'H5 PASS — a late paid on a cancelled tournament queues a refund';

  -- ===== H6: late paid in a reschedule window ================================
  v_t := pg_temp.tournament(v_org, 'CH LATE RESCHEDULE', 10);
  v_res := start_checkout(v_p[4], v_t, pg_temp.line(v_p[4]));
  v_reg := (v_res->'items'->0->>'registration_id')::uuid;
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET created_at = now() - interval '5 minutes' WHERE id = v_attempt;
  v_res2 := start_checkout(v_p[5], v_t, pg_temp.line(v_p[5]));
  v_reg2 := (v_res2->'items'->0->>'registration_id')::uuid;
  v_attempt2 := (v_res2->>'checkout_attempt_id')::uuid;
  INSERT INTO tournament_reschedule_requests (
    tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date,
    status, reviewed_by, reviewed_at, choice_deadline
  ) VALUES (
    v_t, v_owner, 'Venue moved', current_date + 30, current_date + 31, current_date + 37, current_date + 38,
    'approved', v_owner, now(), now() + interval '3 days'
  ) RETURNING id INTO v_req;

  v_res := settle_checkout_attempt(v_attempt, true, 4000);
  IF NOT (v_res->'reschedule_choice_opened') ? v_reg::text
     OR (v_res->>'reschedule_request_id')::integer IS DISTINCT FROM v_req
     OR NOT EXISTS (SELECT 1 FROM tournament_reschedule_responses WHERE request_id = v_req AND registration_id = v_reg) THEN
    RAISE EXCEPTION 'H6 FAIL: a checkout started before the approval got no choice: %', v_res;
  END IF;
  v_res2 := settle_checkout_attempt(v_attempt2, true, 4000);
  IF jsonb_array_length(v_res2->'reschedule_choice_opened') <> 0
     OR v_res2->>'reschedule_request_id' IS NOT NULL
     OR EXISTS (SELECT 1 FROM tournament_reschedule_responses WHERE registration_id = v_reg2) THEN
    RAISE EXCEPTION 'H6 FAIL: a checkout started with the approval must not get a choice: %', v_res2;
  END IF;
  RAISE NOTICE 'H6 PASS — a late paid from before the approval opens a choice; one from after does not';

  -- ===== H7: paid twice ======================================================
  v_t := pg_temp.tournament(v_org, 'CH DUPLICATE', 10);
  v_res := start_checkout(v_p[6], v_t, pg_temp.line(v_p[6]));
  v_reg := (v_res->'items'->0->>'registration_id')::uuid;
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  v_res2 := start_checkout(v_p[6], v_t, pg_temp.line(v_p[6]));
  v_attempt2 := (v_res2->>'checkout_attempt_id')::uuid;
  v_res2 := settle_checkout_attempt(v_attempt2, true, 4000);
  IF (v_res2->>'duplicate_payment')::boolean THEN
    RAISE EXCEPTION 'H7 FAIL: the first payment is not a duplicate: %', v_res2;
  END IF;
  SELECT current_payment_id INTO v_pay FROM registrations WHERE id = v_reg;

  v_res := settle_checkout_attempt(v_attempt, true, 4000);
  IF NOT (v_res->>'duplicate_payment')::boolean
     OR NOT (v_res->'duplicate_registration_ids') ? v_reg::text
     OR jsonb_array_length(v_res->'newly_confirmed') <> 0 THEN
    RAISE EXCEPTION 'H7 FAIL: the second payment was not flagged: %', v_res;
  END IF;
  IF (SELECT current_payment_id FROM registrations WHERE id = v_reg) <> v_pay
     OR (SELECT status::text FROM registrations WHERE id = v_reg) <> 'confirmed' THEN
    RAISE EXCEPTION 'H7 FAIL: the duplicate moved the registration';
  END IF;
  SELECT id INTO v_line2 FROM payments WHERE checkout_attempt_id = v_attempt;
  SELECT f.id INTO v_refund FROM refunds f JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
  WHERE registration_id = v_reg AND payment_id = v_line2 AND reason = 'duplicate_payment'
    AND processed_at IS NULL;
  IF v_refund IS NULL OR (SELECT count(*) FROM refunds WHERE registration_id = v_reg) <> 1 THEN
    RAISE EXCEPTION 'H7 FAIL: the second payment''s refund was not queued';
  END IF;
  IF tournament_payout_block_reason(v_t) IS DISTINCT FROM 'refund_pending' THEN
    RAISE EXCEPTION 'H7 FAIL: the payout should wait for the refund, got %', tournament_payout_block_reason(v_t);
  END IF;
  UPDATE checkout_attempts SET gateway_transaction_id = 'dup-extra' WHERE id = v_attempt;
  UPDATE checkout_attempts SET gateway_transaction_id = 'dup-entry' WHERE id = v_attempt2;
  IF NOT EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(interval '0', 100) WHERE checkout_refund_id = test.checkout_refund(v_refund)) THEN
    RAISE EXCEPTION 'H7 FAIL: the sweep does not send the refund';
  END IF;
  v_res := claim_refund_fire(test.checkout_refund(v_refund), interval '10 minutes');
  IF v_res->>'original_gateway_transaction_id' IS DISTINCT FROM 'dup-extra'
     OR (v_res->>'refund_amount_cents')::integer <> 4000 THEN
    RAISE EXCEPTION 'H7 FAIL: the refund is not of the second purchase: %', v_res;
  END IF;
  PERFORM settle_refund(test.checkout_refund(v_refund), 'dup-refund', true);
  v_res := settle_checkout_attempt(v_attempt, true, 4000);
  IF (SELECT count(*) FROM refunds WHERE registration_id = v_reg) <> 1
     OR tournament_payout_block_reason(v_t) IS NOT NULL
     OR (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t)
        <> (SELECT net_amount_cents FROM payments WHERE id = v_pay) THEN
    RAISE EXCEPTION 'H7 FAIL: the organizer should be owed one entry after the refund, owed %',
      (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t);
  END IF;
  RAISE NOTICE 'H7 PASS — a second paid line for a confirmed registration is refunded and never paid out';

  -- ===== H8: the tournament is cancelled after a double payment ==============
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
  VALUES (v_t, v_owner, 'Venue lost') RETURNING id INTO v_req;
  PERFORM review_tournament_cancellation(v_req, test.admin('ch-h8-admin@test.local'), 'approve', NULL);
  IF NOT EXISTS (SELECT 1 FROM refunds f JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
                 WHERE f.payment_id = v_pay AND f.reason = 'tournament_cancelled' AND cr.processed_at IS NULL) THEN
    RAISE EXCEPTION 'H8 FAIL: the entry''s own payment was not queued for refund';
  END IF;
  v_res := record_out_of_band_refund('dup-extra', 'dup-other', 4000);
  IF (v_res->>'recorded')::boolean THEN
    RAISE EXCEPTION 'H8 FAIL: the second payment was refunded twice: %', v_res;
  END IF;
  PERFORM settle_refund((SELECT checkout_refund_id FROM refunds WHERE payment_id = v_pay), 'entry-refund', true);
  IF (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 0 THEN
    RAISE EXCEPTION 'H8 FAIL: nothing should be owed once both payments are back';
  END IF;
  RAISE NOTICE 'H8 PASS — both payments go back when the tournament is cancelled, once each';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
