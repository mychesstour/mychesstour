-- =============================================================================
-- Returning prize pool money to its funders (#610,
-- 20261212090100_prize_pool_returns.sql):
--   R1  a cancelled tournament returns the whole pool, pro rata to what each
--       purchase paid in, the shares adding up exactly; a second queue adds
--       nothing
--   R2  the rounding remainder goes to the earliest payment
--   R3  after the last day of play, before the entry deadline, only money
--       beyond the declared prizes goes back; nothing before the last day,
--       nothing while a cancellation is under review
--   R4  past the claim deadline, everything not being sent to a winner
--   R5  claim, settle, redelivery, failure then late success, and the ledger:
--       prize_pool_balance_cents and prize_pool_position drain, net payout
--       doesn't move
--   R6  a return in flight is held back from awards (available_prize_pool_cents)
--   R7  record_manual_prize_return: refused in flight or settled, books the
--       ledger otherwise
--   R8  money paid into a pool the platform no longer distributes goes back
--   R9  the daily work lists: list_prize_pool_return_candidates and
--       list_unfired_prize_returns (grace period, fired, no purchase)
--   R10 three months after the tournament: winner entry closes, and a
--       declared prize nobody was entered for goes back; awards entered and
--       not yet paid stay held
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_tournament(
  p_org uuid, p_name text, p_start date, p_end date, p_distribution text DEFAULT 'platform'
) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address, timezone,
    start_date, end_date, registration_deadline,
    format, time_control, entry_fees, prizes, max_participants, status
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    p_start, p_end, p_start::timestamptz - interval '1 day',
    '{"type":"classical","rounds":9,"system":"swiss"}',
    '{"base_minutes":90,"increment_seconds":30}',
    '{"standard": {"amount_cents": 10000}}',
    jsonb_build_object(
      'categories', jsonb_build_array(jsonb_build_object(
        'name', 'Open',
        'funding', jsonb_build_object('source', 'sponsor', 'funder_name', 'Acme'),
        'entries', jsonb_build_array(
          jsonb_build_object('place', '1st', 'amount_cents', 30000),
          jsonb_build_object('place', '2nd', 'amount_cents', 20000))
      )),
      'special', '[]'::jsonb,
      'distribution', p_distribution
    ),
    100, 'published'
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.fund(p_t uuid, p_funder text, p_amount integer, p_paid_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_transaction_id)
    VALUES (p_t, p_funder, lower(p_funder) || '@sponsor.test', p_amount, 'ppr_' || gen_random_uuid())
    RETURNING id INTO v_id;
  PERFORM settle_prize_funding(v_id, true, p_amount);
  UPDATE prize_fundings SET paid_at = p_paid_at WHERE id = v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.returnable(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  SELECT returnable_cents FROM prize_pool_returnable(p_t);
$$;

DO $$
DECLARE
  v_org      uuid;
  v_admin    uuid;
  v_player   uuid;
  v_t        uuid;
  v_f1       uuid;
  v_f2       uuid;
  v_f3       uuid;
  v_res      jsonb;
  v_ret      prize_returns;
  v_ret_id   uuid;
  v_count    integer;
  v_sum      integer;
  v_text     text;
  v_pos      record;
  v_summary  tournament_payout_summary%ROWTYPE;
  v_award    uuid;
BEGIN
  INSERT INTO users (email, first_name, last_name) VALUES ('ppr-admin@test.local', 'A', 'T') RETURNING id INTO v_admin;
  INSERT INTO users (email, first_name, last_name) VALUES ('ppr-player@test.local', 'P', 'T') RETURNING id INTO v_player;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status)
    VALUES ('PPR ORG', 'ppr-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved')
    RETURNING id INTO v_org;

  -- ===== R1: cancelled, the whole pool, pro rata =============================
  v_t  := pg_temp.make_tournament(v_org, 'PPR CANCELLED', current_date + 30, current_date + 31);
  v_f1 := pg_temp.fund(v_t, 'Acme', 30000, now() - interval '3 days');
  v_f2 := pg_temp.fund(v_t, 'Beta', 15000, now() - interval '2 days');
  v_f3 := pg_temp.fund(v_t, 'Acme', 5000,  now() - interval '1 day');

  IF pg_temp.returnable(v_t) <> 0 THEN
    RAISE EXCEPTION 'R1 FAIL: a published tournament before its last day returns nothing, got %', pg_temp.returnable(v_t);
  END IF;

  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  IF pg_temp.returnable(v_t) <> 50000 THEN
    RAISE EXCEPTION 'R1 FAIL: a cancelled pool returns everything, got %', pg_temp.returnable(v_t);
  END IF;
  IF (SELECT reason FROM prize_pool_returnable(v_t)) <> 'tournament_cancelled' THEN
    RAISE EXCEPTION 'R1 FAIL: reason should be tournament_cancelled';
  END IF;

  v_res := queue_prize_pool_return(v_t);
  IF (v_res->>'total_cents')::integer <> 50000 OR jsonb_array_length(v_res->'queued') <> 3 THEN
    RAISE EXCEPTION 'R1 FAIL: expected 3 shares totalling 50000, got %', v_res;
  END IF;
  IF (SELECT amount_cents FROM prize_returns WHERE prize_funding_id = v_f1) <> 30000
     OR (SELECT amount_cents FROM prize_returns WHERE prize_funding_id = v_f2) <> 15000
     OR (SELECT amount_cents FROM prize_returns WHERE prize_funding_id = v_f3) <> 5000 THEN
    RAISE EXCEPTION 'R1 FAIL: each purchase gets back what it paid in';
  END IF;

  v_res := queue_prize_pool_return(v_t);
  IF jsonb_array_length(v_res->'queued') <> 0 OR pg_temp.returnable(v_t) <> 0 THEN
    RAISE EXCEPTION 'R1 FAIL: a second queue must add nothing, got %', v_res;
  END IF;
  SELECT * INTO v_pos FROM prize_pool_position(v_t);
  IF v_pos.returning_cents <> 50000 OR v_pos.available_cents <> 0 OR v_pos.balance_cents <> 50000 THEN
    RAISE EXCEPTION 'R1 FAIL: position should show 50000 returning, 0 available, balance 50000: %', row_to_json(v_pos);
  END IF;
  RAISE NOTICE 'R1 PASS';

  -- ===== R2: the rounding remainder =========================================
  v_t  := pg_temp.make_tournament(v_org, 'PPR ROUNDING', current_date - 3, current_date - 2);
  v_f1 := pg_temp.fund(v_t, 'Acme', 20000, now() - interval '3 days');
  v_f2 := pg_temp.fund(v_t, 'Beta', 20000, now() - interval '2 days');
  v_f3 := pg_temp.fund(v_t, 'Gamma', 10001, now() - interval '1 day');
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents,
    approval, status, entered_by, reviewed_by, reviewed_at
  ) VALUES (
    v_t, v_org, v_player, 'Open', '2nd', 20000, 'approved', 'processing', v_admin, v_admin, now()
  );
  IF pg_temp.returnable(v_t) <> 30001 THEN
    RAISE EXCEPTION 'R2 FAIL: an award being sent stays held; expected 30001, got %', pg_temp.returnable(v_t);
  END IF;
  PERFORM queue_prize_pool_return(v_t);
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_sum FROM prize_returns WHERE tournament_id = v_t;
  IF v_sum <> 30001 THEN
    RAISE EXCEPTION 'R2 FAIL: shares must add up to 30001, got %', v_sum;
  END IF;
  IF (SELECT amount_cents FROM prize_returns WHERE prize_funding_id = v_f1) <> 12001
     OR (SELECT amount_cents FROM prize_returns WHERE prize_funding_id = v_f2) <> 12000
     OR (SELECT amount_cents FROM prize_returns WHERE prize_funding_id = v_f3) <> 6000 THEN
    RAISE EXCEPTION 'R2 FAIL: expected 12001 / 12000 / 6000 (remainder to the earliest), got %',
      (SELECT string_agg(amount_cents::text, ' / ' ORDER BY f.paid_at)
         FROM prize_returns r JOIN prize_fundings f ON f.id = r.prize_funding_id WHERE r.tournament_id = v_t);
  END IF;
  RAISE NOTICE 'R2 PASS';

  -- ===== R3: after the last day, before the deadline ========================
  v_t  := pg_temp.make_tournament(v_org, 'PPR RESIDUAL', current_date - 3, current_date - 2);
  v_f1 := pg_temp.fund(v_t, 'Acme', 60000, now() - interval '3 days');
  IF pg_temp.returnable(v_t) <> 10000 THEN
    RAISE EXCEPTION 'R3 FAIL: only the 10000 beyond the declared 50000 goes back, got %', pg_temp.returnable(v_t);
  END IF;
  IF (SELECT reason FROM prize_pool_returnable(v_t)) <> 'not_awarded' THEN
    RAISE EXCEPTION 'R3 FAIL: reason should be not_awarded';
  END IF;

  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_admin, 'Testing') RETURNING id INTO v_ret_id;
  IF pg_temp.returnable(v_t) <> 0 THEN
    RAISE EXCEPTION 'R3 FAIL: nothing goes back while a cancellation is under review';
  END IF;
  DELETE FROM tournament_cancellation_requests WHERE id = v_ret_id;

  UPDATE tournaments SET start_date = current_date + 3, end_date = current_date + 4 WHERE id = v_t;
  IF pg_temp.returnable(v_t) <> 0 THEN
    RAISE EXCEPTION 'R3 FAIL: nothing goes back before the last day of play';
  END IF;
  UPDATE tournaments SET start_date = current_date - 3, end_date = current_date - 2 WHERE id = v_t;
  RAISE NOTICE 'R3 PASS';

  -- ===== R4: past the claim deadline ========================================
  v_t  := pg_temp.make_tournament(v_org, 'PPR OLD', '2025-02-27', '2025-02-28');
  v_f1 := pg_temp.fund(v_t, 'Acme', 50000, now() - interval '400 days');
  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents,
    approval, status, entered_by, reviewed_by, reviewed_at
  ) VALUES (
    v_t, v_org, v_player, 'Open', '1st', 30000, 'approved', 'pending', v_admin, v_admin, now()
  ) RETURNING id INTO v_award;
  IF pg_temp.returnable(v_t) <> 50000 THEN
    RAISE EXCEPTION 'R4 FAIL: past the deadline an unclaimed award holds nothing, got %', pg_temp.returnable(v_t);
  END IF;
  UPDATE prize_awards SET status = 'processing' WHERE id = v_award;
  IF pg_temp.returnable(v_t) <> 20000 THEN
    RAISE EXCEPTION 'R4 FAIL: an award being sent stays held, got %', pg_temp.returnable(v_t);
  END IF;
  RAISE NOTICE 'R4 PASS';

  -- ===== R5: claim, settle, redelivery ======================================
  v_t  := pg_temp.make_tournament(v_org, 'PPR SETTLE', current_date - 3, current_date - 2);
  v_f1 := pg_temp.fund(v_t, 'Acme', 50000, now() - interval '3 days');
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  PERFORM queue_prize_pool_return(v_t);
  SELECT * INTO v_ret FROM prize_returns WHERE tournament_id = v_t;

  v_res := claim_prize_return_fire(v_ret.id, interval '15 minutes');
  IF NOT (v_res->>'claimed')::boolean
     OR v_res->>'chip_purchase_id' IS DISTINCT FROM (SELECT chip_transaction_id FROM prize_fundings WHERE id = v_f1)
     OR (v_res->>'amount_cents')::integer <> 50000
     OR (v_res->>'purchase_total_cents')::integer <> 50000
     OR (v_res->>'already_refunded_cents')::integer <> 0 THEN
    RAISE EXCEPTION 'R5 FAIL: claim should hand back the purchase and amount, got %', v_res;
  END IF;
  v_res := claim_prize_return_fire(v_ret.id, interval '15 minutes');
  IF (v_res->>'claimed')::boolean OR v_res->>'reason' <> 'in_flight' THEN
    RAISE EXCEPTION 'R5 FAIL: a second claim is in_flight, got %', v_res;
  END IF;

  v_res := settle_prize_return(v_ret.id, NULL, false, NULL);
  IF NOT (v_res->>'newly_failed')::boolean THEN
    RAISE EXCEPTION 'R5 FAIL: the first failure is newly_failed, got %', v_res;
  END IF;
  v_res := settle_prize_return(v_ret.id, NULL, false, NULL);
  IF (v_res->>'newly_failed')::boolean THEN
    RAISE EXCEPTION 'R5 FAIL: a repeated failure is not newly_failed';
  END IF;
  IF (SELECT processed_at FROM prize_returns WHERE id = v_ret.id) IS NOT NULL THEN
    RAISE EXCEPTION 'R5 FAIL: a failure leaves the return pending';
  END IF;

  v_res := settle_prize_return(v_ret.id, 'refund_ppr_1', true, 'visa');
  IF NOT (v_res->>'newly_settled')::boolean THEN
    RAISE EXCEPTION 'R5 FAIL: a late success settles, got %', v_res;
  END IF;
  v_res := settle_prize_return(v_ret.id, 'refund_ppr_1', true, 'visa');
  IF (v_res->>'newly_settled')::boolean OR NOT (v_res->>'already_processed')::boolean THEN
    RAISE EXCEPTION 'R5 FAIL: a redelivery is a no-op, got %', v_res;
  END IF;
  SELECT COUNT(*) INTO v_count FROM payments WHERE tournament_id = v_t AND type = 'prize_return';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'R5 FAIL: exactly one prize_return ledger row, got %', v_count;
  END IF;

  SELECT * INTO v_summary FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_summary.total_prize_returned_cents <> 50000 OR v_summary.prize_pool_balance_cents <> 0
     OR v_summary.net_payout_cents <> 0 THEN
    RAISE EXCEPTION 'R5 FAIL: summary should show 50000 returned, balance 0, net payout 0: %', row_to_json(v_summary);
  END IF;
  SELECT * INTO v_pos FROM prize_pool_position(v_t);
  IF v_pos.returned_cents <> 50000 OR v_pos.returning_cents <> 0 OR v_pos.balance_cents <> 0 THEN
    RAISE EXCEPTION 'R5 FAIL: position after settling: %', row_to_json(v_pos);
  END IF;
  v_res := claim_prize_return_fire(v_ret.id, interval '0 seconds');
  IF v_res->>'reason' <> 'settled' THEN
    RAISE EXCEPTION 'R5 FAIL: a settled return can''t be claimed, got %', v_res;
  END IF;
  IF pg_temp.returnable(v_t) <> 0 THEN
    RAISE EXCEPTION 'R5 FAIL: nothing left to return';
  END IF;
  RAISE NOTICE 'R5 PASS';

  -- ===== R6: held back from awards ==========================================
  v_t  := pg_temp.make_tournament(v_org, 'PPR AVAILABLE', current_date - 3, current_date - 2);
  v_f1 := pg_temp.fund(v_t, 'Acme', 60000, now() - interval '3 days');
  IF available_prize_pool_cents(v_t) <> 60000 THEN
    RAISE EXCEPTION 'R6 FAIL: 60000 available before any return';
  END IF;
  PERFORM queue_prize_pool_return(v_t);
  IF available_prize_pool_cents(v_t) <> 50000 THEN
    RAISE EXCEPTION 'R6 FAIL: a 10000 return in flight is held back, got %', available_prize_pool_cents(v_t);
  END IF;
  RAISE NOTICE 'R6 PASS';

  -- ===== R7: recorded by hand ===============================================
  SELECT id INTO v_ret_id FROM prize_returns WHERE tournament_id = v_t;
  PERFORM claim_prize_return_fire(v_ret_id, interval '15 minutes');
  v_text := pg_temp.error_of(format(
    'SELECT record_manual_prize_return(%L, %L, %L, interval ''15 minutes'')', v_ret_id, v_admin, 'TRF-1'));
  IF v_text IS NULL OR v_text NOT LIKE '%PRIZE_RETURN_NOT_RECORDABLE: in_flight%' THEN
    RAISE EXCEPTION 'R7 FAIL: refused while in flight, got %', v_text;
  END IF;
  v_text := pg_temp.error_of(format(
    'SELECT record_manual_prize_return(%L, %L, %L, interval ''0 seconds'')', v_ret_id, v_admin, '  '));
  IF v_text IS NULL OR v_text NOT LIKE '%PRIZE_RETURN_REFERENCE_REQUIRED%' THEN
    RAISE EXCEPTION 'R7 FAIL: a reference is required, got %', v_text;
  END IF;
  v_res := record_manual_prize_return(v_ret_id, v_admin, ' TRF-1 ', interval '0 seconds');
  IF NOT (v_res->>'newly_settled')::boolean THEN
    RAISE EXCEPTION 'R7 FAIL: recording settles, got %', v_res;
  END IF;
  SELECT * INTO v_ret FROM prize_returns WHERE id = v_ret_id;
  IF v_ret.manual_reference <> 'TRF-1' OR v_ret.recorded_by <> v_admin OR v_ret.processed_at IS NULL THEN
    RAISE EXCEPTION 'R7 FAIL: the return should record the reference and admin';
  END IF;
  IF (SELECT payment_method FROM payments WHERE id = v_ret.payment_id) <> 'manual'
     OR (SELECT chip_transaction_id FROM payments WHERE id = v_ret.payment_id) IS NOT NULL THEN
    RAISE EXCEPTION 'R7 FAIL: the ledger row is a manual one with no CHIP id';
  END IF;
  v_text := pg_temp.error_of(format(
    'SELECT record_manual_prize_return(%L, %L, %L, interval ''0 seconds'')', v_ret_id, v_admin, 'TRF-2'));
  IF v_text IS NULL OR v_text NOT LIKE '%PRIZE_RETURN_NOT_RECORDABLE: settled%' THEN
    RAISE EXCEPTION 'R7 FAIL: a settled return can''t be recorded again, got %', v_text;
  END IF;
  IF available_prize_pool_cents(v_t) <> 50000 THEN
    RAISE EXCEPTION 'R7 FAIL: 50000 still available for the declared prizes, got %', available_prize_pool_cents(v_t);
  END IF;
  RAISE NOTICE 'R7 PASS';

  -- ===== R8: the platform no longer distributes ============================
  v_t  := pg_temp.make_tournament(v_org, 'PPR ORGANIZER', current_date + 30, current_date + 31, 'organizer');
  v_f1 := pg_temp.fund(v_t, 'Acme', 25000, now() - interval '1 day');
  IF pg_temp.returnable(v_t) <> 25000 THEN
    RAISE EXCEPTION 'R8 FAIL: money in an organizer-paid pool goes straight back, got %', pg_temp.returnable(v_t);
  END IF;
  RAISE NOTICE 'R8 PASS';

  -- ===== R9: work lists =====================================================
  IF NOT EXISTS (SELECT 1 FROM list_prize_pool_return_candidates() c WHERE c = v_t) THEN
    RAISE EXCEPTION 'R9 FAIL: the organizer-paid pool is a candidate';
  END IF;
  IF EXISTS (
    SELECT 1 FROM list_prize_pool_return_candidates() c
    JOIN tournaments t ON t.id = c WHERE t.name = 'PPR SETTLE'
  ) THEN
    RAISE EXCEPTION 'R9 FAIL: a fully returned pool is not a candidate';
  END IF;

  PERFORM queue_prize_pool_return(v_t);
  SELECT id INTO v_ret_id FROM prize_returns WHERE tournament_id = v_t;
  IF EXISTS (SELECT 1 FROM list_unfired_prize_returns(interval '1 minute', 100) WHERE return_id = v_ret_id) THEN
    RAISE EXCEPTION 'R9 FAIL: a return inside the grace period is not listed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM list_unfired_prize_returns(interval '0 seconds', 100) WHERE return_id = v_ret_id) THEN
    RAISE EXCEPTION 'R9 FAIL: an unfired return past the grace period is listed';
  END IF;
  PERFORM claim_prize_return_fire(v_ret_id, interval '15 minutes');
  IF EXISTS (SELECT 1 FROM list_unfired_prize_returns(interval '0 seconds', 100) WHERE return_id = v_ret_id) THEN
    RAISE EXCEPTION 'R9 FAIL: a fired return leaves the list';
  END IF;

  UPDATE prize_fundings SET chip_transaction_id = NULL WHERE id = v_f1;
  UPDATE prize_returns SET last_fired_at = NULL WHERE id = v_ret_id;
  IF EXISTS (SELECT 1 FROM list_unfired_prize_returns(interval '0 seconds', 100) WHERE return_id = v_ret_id) THEN
    RAISE EXCEPTION 'R9 FAIL: a return with no CHIP purchase is not listed';
  END IF;
  v_res := claim_prize_return_fire(v_ret_id, interval '15 minutes');
  IF v_res->>'reason' <> 'no_purchase' THEN
    RAISE EXCEPTION 'R9 FAIL: claim refuses no_purchase, got %', v_res;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM list_prize_returns(interval '15 minutes') WHERE return_id = v_ret_id AND processed_at IS NULL AND fire_due) THEN
    RAISE EXCEPTION 'R9 FAIL: the admin list shows open returns';
  END IF;
  RAISE NOTICE 'R9 PASS';

  -- ===== R10: the three-month winner entry deadline ========================
  v_t  := pg_temp.make_tournament(v_org, 'PPR ENTRY OPEN', current_date - 61, current_date - 60);
  v_f1 := pg_temp.fund(v_t, 'Acme', 60000, now() - interval '61 days');
  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents, entered_by
  ) VALUES (v_t, v_org, v_player, 'Open', '2nd', 5000, v_admin);
  IF pg_temp.returnable(v_t) <> 10000 THEN
    RAISE EXCEPTION 'R10 FAIL: inside three months every declared prize stays held, got %', pg_temp.returnable(v_t);
  END IF;
  IF prize_winner_entry_deadline(v_t)
     <> (((current_date - 60) + 1)::timestamp + interval '3 months') AT TIME ZONE 'Asia/Kuala_Lumpur' THEN
    RAISE EXCEPTION 'R10 FAIL: the entry deadline is three calendar months after the last day, got %', prize_winner_entry_deadline(v_t);
  END IF;

  v_t  := pg_temp.make_tournament(v_org, 'PPR ENTRY CLOSED', current_date - 125, current_date - 124);
  v_f1 := pg_temp.fund(v_t, 'Acme', 60000, now() - interval '125 days');
  IF pg_temp.returnable(v_t) <> 60000 THEN
    RAISE EXCEPTION 'R10 FAIL: past three months with no winner entered, the whole pool goes back, got %', pg_temp.returnable(v_t);
  END IF;
  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents,
    approval, status, entered_by, reviewed_by, reviewed_at
  ) VALUES (
    v_t, v_org, v_player, 'Open', '1st', 30000, 'approved', 'pending', v_admin, v_admin, now()
  );
  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents, entered_by
  ) VALUES (v_t, v_org, v_player, 'Open', '2nd', 5000, v_admin);
  IF pg_temp.returnable(v_t) <> 25000 THEN
    RAISE EXCEPTION 'R10 FAIL: an approved unclaimed award and one under review stay held (35000), got %', pg_temp.returnable(v_t);
  END IF;
  IF (SELECT reason FROM prize_pool_returnable(v_t)) <> 'not_awarded' THEN
    RAISE EXCEPTION 'R10 FAIL: reason should be not_awarded';
  END IF;
  v_text := pg_temp.error_of(format(
    'SELECT enter_prize_award(%L, %L, %L, %L, 1000, %L)', v_t, v_player, 'Open', '2nd', v_admin));
  IF v_text IS NULL OR v_text NOT LIKE '%PRIZE_AWARD_NOT_ALLOWED: winner_entry_closed%' THEN
    RAISE EXCEPTION 'R10 FAIL: entering a winner after three months is refused, got %', v_text;
  END IF;
  PERFORM queue_prize_pool_return(v_t);
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_sum FROM prize_returns WHERE tournament_id = v_t;
  IF v_sum <> 25000 THEN
    RAISE EXCEPTION 'R10 FAIL: the queued return should be 25000, got %', v_sum;
  END IF;
  RAISE NOTICE 'R10 PASS';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
