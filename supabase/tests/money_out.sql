-- =============================================================================
-- Regression test: late paid sends, payouts before the end, and the
-- rescheduled deadline (#1004).
--
-- Covers:
--   M1  a late paid on a failed automatic payout is booked, and its retry that
--       hasn't gone out is failed ('superseded_by_late_paid')
--   M2  with the retry already being sent, the late paid is still booked; the
--       retry is left alone and reported
--
--   M3  an early transfer paid late while its retry is being sent is booked,
--       and so is the retry: both count as committed, and the request can't be
--       sent a third time
--   M7  a transfer retried twice and then paid late stops the last retry
--
-- M4 (prize awards) went with platform prize distribution in the revised
-- schema.
--   M5  queue_payout refuses before the tournament ends, and the admin
--       candidate list gives the same reason
--   M6  an approved reschedule clamps the deadline to midnight at the venue,
--       whatever the session's time zone
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

-- A published tournament with p_players paid registrations (net 9300 each),
-- p_days_ago days after it ended (negative: it starts in -p_days_ago days).
CREATE FUNCTION pg_temp.tournament(p_org uuid, p_players integer, p_days_ago integer)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t      uuid;
  v_player uuid;
  v_res    jsonb;
  v_start  date := current_date - p_days_ago - 1;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'MONEY OUT ' || gen_random_uuid(), 'Venue', 'Selangor', 'Address',
    v_start, v_start + 1, (v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '2 days',
    'classical', 5, 'swiss', 90, 0,
    100, 'published', 't-' || gen_random_uuid(),
    (v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '30 days',
    (v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '2 days'
  ) RETURNING id INTO v_t;

  FOR i IN 1..p_players LOOP
    v_player := test.account('mo-' || gen_random_uuid() || '@test.local', 'M', 'O');
    v_res := test.create_registration_with_payment(test.pid(v_player), v_t, 'standard', 10000);
    PERFORM test.settle_registration_payment((v_res->>'payment_id')::bigint, true, 10000);
  END LOOP;
  RETURN v_t;
END $$;

DO $$
DECLARE
  v_org      uuid;
  v_owner    uuid;
  v_admin    uuid;
  v_winner   uuid;
  v_t        uuid;
  v_f        uuid;
  v_r        uuid;
  v_res      jsonb;
  v_po       payouts;
  v_err      text;
  v_deadline timestamptz;
  v_request  integer;
BEGIN
  v_owner := test.account('mo-owner@test.local', 'O', 'M');
  v_admin := test.admin('mo-admin@test.local');
  v_org := test.organization('MO ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  UPDATE organizations SET email = 'mo-org@test.local' WHERE id = v_org;
  INSERT INTO organizer_agreement_acceptances (organization_id, version) VALUES (v_org, current_organizer_agreement_version());
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, checked_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100000301', 'verified', 950001, now());
  PERFORM test.grant(v_owner, 'owner', v_org);

  -- ===== M1: late paid, retry not sent =======================================
  v_t := pg_temp.tournament(v_org, 1, 10);
  v_f := queue_payout(v_t, NULL, v_admin);
  PERFORM settle_payout(v_f, 960001, false, NULL, NULL, 'send_instruction_failed');
  v_r := queue_payout(v_t, NULL, v_admin);
  IF (SELECT superseded_by FROM payouts WHERE id = v_f) IS DISTINCT FROM v_r THEN
    RAISE EXCEPTION 'M1 FAIL: the retry is not linked';
  END IF;

  v_res := settle_payout(v_f, 960001, true, 9300, NULL, NULL);
  SELECT * INTO v_po FROM payouts WHERE id = v_f;
  IF NOT (v_res->>'paid_after_failed')::boolean OR (v_res->>'already_processed')::boolean
     OR v_res->>'retry_status' <> 'pending' OR (v_res->>'amount_cents')::integer <> 9300
     OR v_po.status <> 'paid' OR v_po.failure_reason IS NOT NULL
     OR v_po.superseded_by IS NOT NULL THEN
    RAISE EXCEPTION 'M1 FAIL: late paid not booked: % / %', v_res, row_to_json(v_po);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger WHERE payout_id = v_f AND type = 'payout' AND amount_cents = -9300) THEN
    RAISE EXCEPTION 'M1 FAIL: no payout entry on the ledger';
  END IF;
  SELECT * INTO v_po FROM payouts WHERE id = v_r;
  IF v_po.status <> 'failed' OR v_po.failure_reason <> 'superseded_by_late_paid' THEN
    RAISE EXCEPTION 'M1 FAIL: the retry was not stopped: %', row_to_json(v_po);
  END IF;
  IF available_payout_cents(v_t) <> 0 THEN
    RAISE EXCEPTION 'M1 FAIL: available=% after the late paid', available_payout_cents(v_t);
  END IF;
  RAISE NOTICE 'M1 PASS — a late paid on a failed payout is booked and its unsent retry failed';

  -- ===== M2: late paid, retry being sent =====================================
  v_t := pg_temp.tournament(v_org, 1, 10);
  v_f := queue_payout(v_t, NULL, v_admin);
  PERFORM settle_payout(v_f, 960002, false, NULL, NULL, 'send_instruction_failed');
  v_r := queue_payout(v_t, NULL, v_admin);
  UPDATE payouts SET status = 'processing', chip_send_instruction_id = 960003, sent_at = now() WHERE id = v_r;

  v_res := settle_payout(v_f, 960002, true, 9300, NULL, NULL);
  IF NOT (v_res->>'paid_after_failed')::boolean OR v_res->>'retry_status' <> 'processing'
     OR (v_res->>'retry_payout_id')::uuid <> v_r
     OR (SELECT status FROM payouts WHERE id = v_f) <> 'paid'
     OR (SELECT superseded_by FROM payouts WHERE id = v_f) IS DISTINCT FROM v_r
     OR (SELECT status FROM payouts WHERE id = v_r) <> 'processing' THEN
    RAISE EXCEPTION 'M2 FAIL: %', v_res;
  END IF;
  RAISE NOTICE 'M2 PASS — a late paid is booked while its retry is in flight, which is reported';

  -- ===== M3: an early transfer paid late beside its retry ====================
  v_t := pg_temp.tournament(v_org, 6, -30);
  v_request := request_early_payout(v_t, v_owner, 10000, 'Venue deposit');
  v_f := (review_payout_request(v_request, v_admin, 'approve', NULL)->>'payout_id')::uuid;
  PERFORM claim_payout_send(v_f);
  PERFORM settle_payout(v_f, 960010, false, NULL, NULL, 'send_instruction_failed');
  v_r := queue_payout(v_t, NULL, v_admin, v_request);
  PERFORM claim_payout_send(v_r);

  v_res := settle_payout(v_f, 960010, true, 10000);
  IF NOT (v_res->>'paid_after_failed')::boolean OR v_res->>'retry_status' <> 'processing'
     OR (SELECT status FROM payouts WHERE id = v_f) <> 'paid'
     OR (SELECT status FROM payouts WHERE id = v_r) <> 'processing' THEN
    RAISE EXCEPTION 'M3 FAIL: the late paid was not booked beside its retry: %', v_res;
  END IF;
  PERFORM settle_payout(v_r, 960011, true, 10000);
  IF (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 6 * 9300 - 20000
     OR (SELECT early_committed_cents FROM early_payout_cap(v_t)) <> 20000 THEN
    RAISE EXCEPTION 'M3 FAIL: both transfers should be booked and committed, owed %, committed %',
      (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t),
      (SELECT early_committed_cents FROM early_payout_cap(v_t));
  END IF;
  v_err := NULL;
  BEGIN
    PERFORM queue_payout(v_t, NULL, v_admin, v_request);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'EARLY_PAYOUT_NOT_ALLOWED: request_already_paid_or_in_flight' THEN
    RAISE EXCEPTION 'M3 FAIL: a third transfer gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'M3 PASS — an early transfer paid late beside its retry is booked, both once';

  -- ===== M7: paid late after two retries ======================================
  v_t := pg_temp.tournament(v_org, 6, -30);
  v_request := request_early_payout(v_t, v_owner, 10000, 'Venue deposit');
  v_f := (review_payout_request(v_request, v_admin, 'approve', NULL)->>'payout_id')::uuid;
  PERFORM claim_payout_send(v_f);
  PERFORM settle_payout(v_f, 960020, false, NULL, NULL, 'send_instruction_failed');
  v_r := queue_payout(v_t, NULL, v_admin, v_request);
  PERFORM claim_payout_send(v_r);
  PERFORM settle_payout(v_r, 960021, false, NULL, NULL, 'send_instruction_failed');
  v_r := queue_payout(v_t, NULL, v_admin, v_request);

  v_res := settle_payout(v_f, 960020, true, 10000);
  IF v_res->>'retry_status' <> 'pending' OR (v_res->>'retry_payout_id')::uuid <> v_r
     OR (SELECT failure_reason FROM payouts WHERE id = v_r) IS DISTINCT FROM 'superseded_by_late_paid'
     OR (SELECT (status, superseded_by) FROM payouts WHERE id = v_f)
        IS DISTINCT FROM ('paid'::payout_status, NULL::uuid) THEN
    RAISE EXCEPTION 'M7 FAIL: the last retry was not stopped: %', v_res;
  END IF;
  RAISE NOTICE 'M7 PASS — a transfer paid late stops the last of its retries';

  -- ===== M5: no full payout before the end ===================================
  v_t := pg_temp.tournament(v_org, 1, -30);
  v_err := NULL;
  BEGIN
    PERFORM queue_payout(v_t, NULL, v_admin);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'PAYOUT_BLOCKED: tournament_not_ended' THEN
    RAISE EXCEPTION 'M5 FAIL: queue_payout before the end gave %', COALESCE(v_err, 'no error');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM list_admin_payout_candidates() c
    WHERE c.tournament_id = v_t AND c.block_reason = 'tournament_not_ended'
  ) THEN
    RAISE EXCEPTION 'M5 FAIL: the candidate list does not say why';
  END IF;
  RAISE NOTICE 'M5 PASS — no full payout before the end';

  -- ===== M6: the rescheduled deadline is clamped in venue time ===============
  -- UTC+14: midnight there is 18:00 the day before in Kuala Lumpur.
  PERFORM set_config('TimeZone', 'Pacific/Kiritimati', true);
  v_t := pg_temp.tournament(v_org, 1, -30);
  UPDATE tournaments
     SET registration_deadline  = start_date::timestamp AT TIME ZONE timezone,
         registration_closed_at = start_date::timestamp AT TIME ZONE timezone
   WHERE id = v_t;
  INSERT INTO tournament_reschedule_requests
    (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date)
    SELECT v_t, v_owner, 'Venue moved', start_date, end_date, start_date + 7, end_date + 7
    FROM tournaments WHERE id = v_t
    RETURNING id INTO v_request;
  PERFORM review_tournament_reschedule(v_request, v_admin, 'approve', NULL);
  SELECT registration_deadline INTO v_deadline FROM tournaments WHERE id = v_t;
  IF v_deadline <> (SELECT start_date::timestamp AT TIME ZONE timezone FROM tournaments WHERE id = v_t) THEN
    RAISE EXCEPTION 'M6 FAIL: deadline % is not midnight at the venue', v_deadline;
  END IF;
  PERFORM set_config('TimeZone', 'UTC', true);
  RAISE NOTICE 'M6 PASS — the rescheduled deadline is midnight at the venue';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
