-- =============================================================================
-- DB regression test for rescheduling a paid tournament (#592):
--   * guard_tournament_paid_fields still refuses a date edit once a player has
--     paid, and lets only review_tournament_reschedule's own UPDATE through
--   * review_tournament_reschedule refuses a request that no longer applies,
--     moves the dates, deadline, early close and fee validity together, opens
--     a choice for each confirmed paid player, and sets the choice deadline
--   * choose_reschedule_options: a refund (queued, registration withdrawn,
--     seat freed), refused for a stranger, a second time, and after the
--     deadline
--   * the refund sweep's work list picks up a reschedule refund on a live
--     tournament, and an open choice blocks payouts
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs. A failing
-- assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

-- The payer's answer for a checkout with one player.
CREATE FUNCTION pg_temp.choose(p_reg uuid, p_actor uuid, p_choice text) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT choose_reschedule_options(p.checkout_attempt_id, p_actor,
    jsonb_build_array(jsonb_build_object('registration_id', p_reg, 'choice', p_choice)))
  FROM registrations r JOIN payments p ON p.id = r.current_payment_id
  WHERE r.id = p_reg;
$$;

DO $$
DECLARE
  v_org       uuid;
  v_admin     uuid;
  v_t         uuid;
  v_soon      uuid;
  v_user_a uuid; v_user_b uuid; v_user_c uuid; v_stranger uuid;
  v_reg_a  uuid; v_reg_b  uuid; v_reg_c  uuid;
  v_pay    bigint;
  v_res    jsonb;
  v_gross  integer;
  v_request integer;
  v_t_row  tournaments;
  v_old_deadline timestamptz;
  v_early  timestamptz := date_trunc('second', now()) + interval '5 days';
  v_refund integer;
  v_seats  integer;
  v_failed boolean;
BEGIN
  v_org := test.organization('RESCHEDULE ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_admin := test.account('rs-admin@test.local', 'Ad', 'T');
  PERFORM test.grant(v_admin, 'platform_admin');
  v_user_a := test.account('rs-a@test.local', 'Aina', 'T');
  v_user_b := test.account('rs-b@test.local', 'Badrul', 'T');
  v_user_c := test.account('rs-c@test.local', 'Chen', 'T');
  v_stranger := test.account('rs-x@test.local', 'Xavier', 'T');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at,
    age_cutoff
  ) VALUES (
    v_org, 'RESCHEDULE ME', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, date_trunc('second', now()) + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), now(), (date_trunc('second', now()) + interval '20 days'),
    'january_1'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (id, tournament_id, tier, amount_cents, early_bird_until, early_bird_discount_cents, max_age)
  VALUES (1, v_t, 'standard', 10000, v_early, 2000, NULL),
         (2, v_t, 'age_based', 6000, NULL, NULL, 13);

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'RESCHEDULE SOON', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 30, date_trunc('second', now()) + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), now(), (date_trunc('second', now()) + interval '20 days')
  ) RETURNING id INTO v_soon;

  -- A and B paid; C is still mid-checkout.
  v_res := test.create_registration_with_payment(test.pid(v_user_a), v_t, 'standard', 10000);
  v_reg_a := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;
  SELECT gross_amount_cents INTO v_gross FROM payments WHERE id = v_pay;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'fpx_b2c');
  UPDATE checkout_attempts SET gateway_transaction_id = 'rs-purchase-a'
    WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = v_pay);

  v_res := test.create_registration_with_payment(test.pid(v_user_b), v_t, 'standard', 10000);
  v_reg_b := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'visa');
  UPDATE checkout_attempts SET gateway_transaction_id = 'rs-purchase-b'
    WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = v_pay);

  v_res := test.create_registration_with_payment(test.pid(v_user_c), v_t, 'standard', 10000);
  v_reg_c := (v_res->>'registration_id')::uuid;

  v_res := test.create_registration_with_payment(test.pid(v_user_a), v_soon, 'standard', 10000);
  v_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay, true, v_gross, 'visa');

  -- ===== R1: a paid tournament's dates can't be edited ======================
  v_failed := false;
  BEGIN
    UPDATE tournaments SET start_date = start_date + 7, end_date = end_date + 7 WHERE id = v_t;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'R1 FAIL: a paid tournament''s dates were edited directly';
  END IF;
  RAISE NOTICE 'R1 PASS — dates stay locked to a plain edit after the first payment';

  -- ===== R2: the bypass lets through only the dates and fee validity ========
  PERFORM set_config('app.reschedule_tournament_id', v_t::text, true);
  v_failed := false;
  BEGIN
    UPDATE tournaments SET time_control_category = 'rapid', rounds = 7 WHERE id = v_t;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'R2 FAIL: the reschedule bypass let the format change';
  END IF;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
  RAISE NOTICE 'R2 PASS — the bypass covers the dates and fee validity only';

  -- ===== R3: a request that no longer applies is refused ====================
  INSERT INTO tournament_reschedule_requests
    (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date)
    VALUES (v_t, v_user_a, 'Too far', current_date + 30, current_date + 31,
            (current_date + 30 + interval '6 months')::date + 1, (current_date + 30 + interval '6 months')::date + 2)
    RETURNING id INTO v_request;
  v_failed := false;
  BEGIN
    PERFORM review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_NOT_ALLOWED: new_start_too_late' THEN
      RAISE EXCEPTION 'R3 FAIL: too-late start refused with %', SQLERRM;
    END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'R3 FAIL: a start more than 6 months later was approved';
  END IF;

  BEGIN
    INSERT INTO tournament_reschedule_requests
      (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date)
      VALUES (v_t, v_user_a, 'Duplicate', current_date + 30, current_date + 31, current_date + 40, current_date + 41);
    RAISE EXCEPTION 'R3 FAIL: a second pending request was accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  UPDATE tournament_reschedule_requests
    SET new_start_date = current_date - 1, new_end_date = current_date
    WHERE id = v_request;
  v_failed := false;
  BEGIN
    PERFORM review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_NOT_ALLOWED: new_start_not_future' THEN
      RAISE EXCEPTION 'R3 FAIL: past start refused with %', SQLERRM;
    END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'R3 FAIL: a start in the past was approved';
  END IF;

  UPDATE tournament_reschedule_requests
    SET old_start_date = current_date + 29, new_start_date = current_date + 44, new_end_date = current_date + 45
    WHERE id = v_request;
  v_failed := false;
  BEGIN
    PERFORM review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_NOT_ALLOWED: dates_changed' THEN
      RAISE EXCEPTION 'R3 FAIL: stale request refused with %', SQLERRM;
    END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'R3 FAIL: a request filed against other dates was approved';
  END IF;
  RAISE NOTICE 'R3 PASS — too late, in the past, stale and duplicate requests are refused';

  -- ===== R4: reject records the reason and moves nothing ====================
  BEGIN
    PERFORM review_tournament_reschedule(v_request, v_admin, 'reject', '  ');
    RAISE EXCEPTION 'R4 FAIL: a blank rejection reason was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;
  PERFORM review_tournament_reschedule(v_request, v_admin, 'reject', 'Pick a closer date');
  IF (SELECT status FROM tournament_reschedule_requests WHERE id = v_request) <> 'rejected'
     OR (SELECT review_note FROM tournament_reschedule_requests WHERE id = v_request) <> 'Pick a closer date'
     OR (SELECT start_date FROM tournaments WHERE id = v_t) <> current_date + 30 THEN
    RAISE EXCEPTION 'R4 FAIL: reject did not record the reason, or moved the tournament';
  END IF;
  BEGIN
    PERFORM review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
    RAISE EXCEPTION 'R4 FAIL: a reviewed request was reviewed again';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%already reviewed' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'R4 PASS — reject keeps the dates and closes the request';

  -- ===== R5: approve moves everything by the start date's shift =============
  -- Not onto dates the schedule doesn't fit (rounds stay within the dates).
  INSERT INTO tournament_schedules (tournament_id, title, starts_at, ends_at, sort_order)
  VALUES (v_t, 'Round 1', current_date + 30 + time '10:00', current_date + 30 + time '14:00', 0),
         (v_t, 'Round 2', current_date + 31 + time '10:00', current_date + 31 + time '14:00', 1);
  INSERT INTO tournament_reschedule_requests
    (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date)
    VALUES (v_t, v_user_a, 'One day only', current_date + 30, current_date + 31, current_date + 44, current_date + 44)
    RETURNING id INTO v_request;
  BEGIN
    PERFORM review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
    RAISE EXCEPTION 'R5 FAIL: approved onto dates that leave a round outside';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_NOT_ALLOWED: schedule_outside_dates' THEN RAISE; END IF;
  END;
  PERFORM review_tournament_reschedule(v_request, v_admin, 'reject', 'Fix the schedule first');

  SELECT registration_deadline INTO v_old_deadline FROM tournaments WHERE id = v_t;
  INSERT INTO tournament_reschedule_requests
    (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date)
    VALUES (v_t, v_user_a, 'Venue flooded', current_date + 30, current_date + 31, current_date + 44, current_date + 46)
    RETURNING id INTO v_request;

  IF tournament_payout_block_reason(v_t) IS DISTINCT FROM 'reschedule_pending' THEN
    RAISE EXCEPTION 'R5 FAIL: a pending request did not block payouts (got %)', tournament_payout_block_reason(v_t);
  END IF;

  v_res := review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
  SELECT * INTO v_t_row FROM tournaments WHERE id = v_t;

  IF v_t_row.start_date <> current_date + 44 OR v_t_row.end_date <> current_date + 46 THEN
    RAISE EXCEPTION 'R5 FAIL: dates are % – %', v_t_row.start_date, v_t_row.end_date;
  END IF;
  IF v_t_row.registration_deadline <> v_old_deadline + interval '14 days' THEN
    RAISE EXCEPTION 'R5 FAIL: deadline % did not move 14 days from %', v_t_row.registration_deadline, v_old_deadline;
  END IF;
  IF (SELECT early_bird_until FROM tournament_entry_fees WHERE tournament_id = v_t AND id = 1)
     <> v_early + interval '14 days' THEN
    RAISE EXCEPTION 'R5 FAIL: early bird ends %',
      (SELECT early_bird_until FROM tournament_entry_fees WHERE tournament_id = v_t AND id = 1);
  END IF;
  IF (SELECT string_agg(tier || ':' || amount_cents || ':' || COALESCE(max_age::text, '-'), ' ' ORDER BY id)
      FROM tournament_entry_fees WHERE tournament_id = v_t) <> 'standard:10000:- age_based:6000:13' THEN
    RAISE EXCEPTION 'R5 FAIL: fees other than the early bird changed';
  END IF;
  IF (v_res->>'choice_deadline')::timestamptz <> now() + interval '3 days' THEN
    RAISE EXCEPTION 'R5 FAIL: choice deadline is %', v_res->>'choice_deadline';
  END IF;
  IF (SELECT array_agg(registration_id ORDER BY registration_id) FROM tournament_reschedule_responses WHERE request_id = v_request)
     IS DISTINCT FROM (SELECT array_agg(id ORDER BY id) FROM registrations WHERE id IN (v_reg_a, v_reg_b)) THEN
    RAISE EXCEPTION 'R5 FAIL: choices should open for A and B only';
  END IF;
  IF tournament_payout_block_reason(v_t) IS DISTINCT FROM 'reschedule_pending' THEN
    RAISE EXCEPTION 'R5 FAIL: an open choice did not block payouts';
  END IF;
  IF COALESCE(current_setting('app.reschedule_tournament_id', true), '') <> '' THEN
    RAISE EXCEPTION 'R5 FAIL: the bypass was left set after approval';
  END IF;
  v_failed := false;
  BEGIN
    UPDATE tournaments SET start_date = start_date + 1, end_date = end_date + 1 WHERE id = v_t;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'R5 FAIL: dates were editable after the reschedule';
  END IF;
  RAISE NOTICE 'R5 PASS — approval moves dates, deadline and fee validity, and opens choices';

  -- ===== R6: a near new start caps the choice deadline ======================
  INSERT INTO tournament_reschedule_requests
    (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date)
    VALUES (v_soon, v_user_a, 'Earlier hall', current_date + 30, current_date + 30, current_date + 3, current_date + 3)
    RETURNING id INTO v_request;
  v_res := review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
  IF (v_res->>'choice_deadline')::timestamptz <> ((current_date + 3)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') THEN
    RAISE EXCEPTION 'R6 FAIL: choice deadline % should be the new start', v_res->>'choice_deadline';
  END IF;
  IF (SELECT registration_deadline FROM tournaments WHERE id = v_soon) > (current_date + 3)::timestamptz THEN
    RAISE EXCEPTION 'R6 FAIL: the deadline is after the new start';
  END IF;
  RAISE NOTICE 'R6 PASS — the choice closes at the new start when that is sooner';

  -- ===== R7: a refund =======================================================
  BEGIN
    PERFORM pg_temp.choose(v_reg_a, v_stranger, 'refund');
    RAISE EXCEPTION 'R7 FAIL: a stranger chose for A';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_CHOICE_FORBIDDEN' THEN RAISE; END IF;
  END;

  v_seats := count_taken_seats(v_t);
  v_res := pg_temp.choose(v_reg_a, v_user_a, 'refund');
  SELECT refund_id INTO v_refund FROM tournament_reschedule_responses WHERE registration_id = v_reg_a;
  IF v_refund IS NULL
     OR (SELECT p.gross_amount_cents FROM refunds f JOIN payments p ON p.id = f.payment_id WHERE f.id = v_refund) <> v_gross
     OR (SELECT reason FROM refunds WHERE id = v_refund) <> 'tournament_rescheduled'
     OR (SELECT processed_at FROM checkout_refunds WHERE id = test.checkout_refund(v_refund)) IS NOT NULL THEN
    RAISE EXCEPTION 'R7 FAIL: the refund was not queued in full';
  END IF;
  IF (SELECT status FROM registrations WHERE id = v_reg_a) <> 'withdrawn'
     OR (SELECT cancelled_at FROM registrations WHERE id = v_reg_a) IS NULL THEN
    RAISE EXCEPTION 'R7 FAIL: A was not withdrawn';
  END IF;
  IF count_taken_seats(v_t) <> v_seats - 1 THEN
    RAISE EXCEPTION 'R7 FAIL: the seat was not freed (% then %)', v_seats, count_taken_seats(v_t);
  END IF;
  BEGIN
    PERFORM pg_temp.choose(v_reg_a, v_user_a, 'keep');
    RAISE EXCEPTION 'R7 FAIL: a choice was changed';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_CHOICE_CLOSED: already_answered' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM pg_temp.choose(v_reg_c, v_user_c, 'refund');
    RAISE EXCEPTION 'R7 FAIL: an unpaid registration was given a choice';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    NULL;
  END;
  BEGIN
    UPDATE registrations SET status = 'pending_payment', cancelled_at = NULL WHERE id = v_reg_a;
    RAISE EXCEPTION 'R7 FAIL: a withdrawn registration was revived';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'ALREADY_REGISTERED:%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'R7 PASS — a refund withdraws the player for good, and a choice is final';

  -- ===== R8: the sweep fires it on a live tournament ========================
  IF EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(interval '1 minute', 100) WHERE checkout_refund_id = test.checkout_refund(v_refund)) THEN
    RAISE EXCEPTION 'R8 FAIL: a refund inside the grace period was listed';
  END IF;
  UPDATE checkout_refunds SET created_at = now() - interval '5 minutes' WHERE id = test.checkout_refund(v_refund);
  IF NOT EXISTS (SELECT 1 FROM list_unfired_cancellation_refunds(interval '1 minute', 100) WHERE checkout_refund_id = test.checkout_refund(v_refund)) THEN
    RAISE EXCEPTION 'R8 FAIL: the reschedule refund is not on the sweep''s list';
  END IF;
  RAISE NOTICE 'R8 PASS — the refund sweep fires a reschedule refund';

  -- ===== R9: after the deadline nothing can be chosen =======================
  UPDATE tournament_reschedule_requests SET choice_deadline = now() - interval '1 second'
    WHERE tournament_id = v_t AND status = 'approved';
  BEGIN
    PERFORM pg_temp.choose(v_reg_b, v_user_b, 'refund');
    RAISE EXCEPTION 'R9 FAIL: a choice was taken after the deadline';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'RESCHEDULE_CHOICE_CLOSED: deadline_passed' THEN RAISE; END IF;
  END;
  IF (SELECT status FROM registrations WHERE id = v_reg_b) <> 'confirmed' THEN
    RAISE EXCEPTION 'R9 FAIL: B, who never answered, lost their place';
  END IF;
  IF tournament_payout_block_reason(v_t) IS DISTINCT FROM 'refund_pending' THEN
    RAISE EXCEPTION 'R9 FAIL: block reason after the deadline is %', tournament_payout_block_reason(v_t);
  END IF;
  RAISE NOTICE 'R9 PASS — no answer by the deadline keeps the place';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
