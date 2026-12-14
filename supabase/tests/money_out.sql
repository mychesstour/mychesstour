-- =============================================================================
-- Regression test: late paid sends, payouts before the end, and the
-- rescheduled deadline (#1004).
--
-- Covers:
--   M1  a late paid on a failed automatic payout is booked, and its retry that
--       hasn't gone out is failed ('superseded_by_late_paid')
--   M2  with the retry already being sent, the late paid is still booked; the
--       retry is left alone and reported
--   M3  an early payout paid late while its retry, holding the same
--       request_seq, is being sent: both rows stand; a retry still awaiting
--       review is rejected instead
--   M4  a late paid on a failed prize award is booked and fails the winner's
--       unsent re-entered award; with that award being sent, nothing is booked
--       and it is reported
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

-- A published tournament with p_players paid registrations (net 9200 each),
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
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees,
    prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'MONEY OUT', 'Venue', 'Selangor', 'Address',
    v_start, v_start + 1, (v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '2 days',
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}',
    '{"categories": [{"name": "Open", "funding": {"source": "sponsor", "funder_name": "Acme"}, "entries": [{"place": "1st", "amount_cents": 5000}]}], "special": [], "distribution": "organizer"}',
    100, 'published', 't-' || gen_random_uuid(),
    (v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '30 days',
    (v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '2 days'
  ) RETURNING id INTO v_t;

  FOR i IN 1..p_players LOOP
    v_player := test.account('mo-' || gen_random_uuid() || '@test.local', 'M', 'O');
    v_res := test.create_registration_with_payment(test.pid(v_player), v_t, 'standard', 10000);
    PERFORM test.settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
  END LOOP;
  RETURN v_t;
END $$;

-- An approved award that was sent and failed, for p_player's 1st in Open.
CREATE FUNCTION pg_temp.failed_award(p_t uuid, p_org uuid, p_player uuid, p_instruction bigint)
RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO prize_awards (
    tournament_id, organization_id, player_id, category, place, amount_cents,
    approval, reviewed_at, status, chip_send_instruction_id, failure_reason, processed_at
  ) VALUES (
    p_t, p_org, p_player, 'Open', '1st', 5000,
    'approved', now(), 'failed', p_instruction, 'send_instruction_failed', now()
  ) RETURNING id;
$$;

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
  v_award    prize_awards;
  v_err      text;
  v_deadline timestamptz;
  v_request  uuid;
BEGIN
  v_owner := test.account('mo-owner@test.local', 'O', 'M');
  v_admin := test.admin('mo-admin@test.local');
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('MO ORG', 'mo-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-MO', now())
    RETURNING id INTO v_org;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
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

  v_res := settle_payout(v_f, 960001, true, 9200, NULL, NULL);
  SELECT * INTO v_po FROM payouts WHERE id = v_f;
  IF NOT (v_res->>'paid_after_failed')::boolean OR (v_res->>'already_processed')::boolean
     OR v_res->>'retry_status' <> 'pending'
     OR v_po.status <> 'paid' OR v_po.settled_amount_cents <> 9200 OR v_po.failure_reason IS NOT NULL
     OR v_po.superseded_by IS NOT NULL THEN
    RAISE EXCEPTION 'M1 FAIL: late paid not booked: % / %', v_res, row_to_json(v_po);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM payments WHERE id = v_po.payment_id AND type = 'organizer_payout' AND status = 'paid' AND net_amount_cents = 9200) THEN
    RAISE EXCEPTION 'M1 FAIL: no ledger row';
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
  UPDATE payouts SET status = 'processing', chip_send_instruction_id = 960003 WHERE id = v_r;

  v_res := settle_payout(v_f, 960002, true, 9200, NULL, NULL);
  IF NOT (v_res->>'paid_after_failed')::boolean OR v_res->>'retry_status' <> 'processing'
     OR (v_res->>'retry_payout_id')::uuid <> v_r
     OR (SELECT status FROM payouts WHERE id = v_f) <> 'paid'
     OR (SELECT superseded_by FROM payouts WHERE id = v_f) IS DISTINCT FROM v_r
     OR (SELECT status FROM payouts WHERE id = v_r) <> 'processing' THEN
    RAISE EXCEPTION 'M2 FAIL: %', v_res;
  END IF;
  RAISE NOTICE 'M2 PASS — a late paid is booked while its retry is in flight, which is reported';

  -- ===== M3: early payouts and request_seq ===================================
  v_t := pg_temp.tournament(v_org, 2, -30);
  v_f := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_f, v_admin, 'approve', NULL);
  PERFORM settle_payout(v_f, 960004, false, NULL, NULL, 'send_instruction_failed');
  v_r := request_early_payout(v_t, v_owner, 4000, 'Venue deposit again');
  PERFORM review_payout_request(v_r, v_admin, 'approve', NULL);
  UPDATE payouts SET status = 'processing', chip_send_instruction_id = 960005 WHERE id = v_r;
  IF (SELECT request_seq FROM payouts WHERE id = v_r) <> (SELECT request_seq FROM payouts WHERE id = v_f) THEN
    RAISE EXCEPTION 'M3 FAIL: the retry did not take the same slot';
  END IF;
  v_res := settle_payout(v_f, 960004, true, 4000, NULL, NULL);
  IF (SELECT status FROM payouts WHERE id = v_f) <> 'paid' OR v_res->>'retry_status' <> 'processing' THEN
    RAISE EXCEPTION 'M3 FAIL: an early late paid beside its in-flight retry: %', v_res;
  END IF;

  v_t := pg_temp.tournament(v_org, 2, -30);
  v_f := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_f, v_admin, 'approve', NULL);
  PERFORM settle_payout(v_f, 960006, false, NULL, NULL, 'send_instruction_failed');
  v_r := request_early_payout(v_t, v_owner, 4000, 'Venue deposit again');
  v_res := settle_payout(v_f, 960006, true, 4000, NULL, NULL);
  SELECT * INTO v_po FROM payouts WHERE id = v_r;
  IF v_po.approval <> 'rejected' OR v_po.rejection_reason NOT LIKE 'The earlier transfer%'
     OR (SELECT superseded_by FROM payouts WHERE id = v_f) IS NOT NULL THEN
    RAISE EXCEPTION 'M3 FAIL: a retry awaiting review was not rejected: %', row_to_json(v_po);
  END IF;
  RAISE NOTICE 'M3 PASS — an early payout paid late keeps its slot story straight';

  -- ===== M4: prize awards ====================================================
  v_t := pg_temp.tournament(v_org, 1, 10);
  v_winner := test.pid(test.account('mo-winner@test.local', 'W', 'M'));
  v_f := pg_temp.failed_award(v_t, v_org, v_winner, 970001);
  INSERT INTO prize_awards (tournament_id, organization_id, player_id, category, place, amount_cents, approval, reviewed_at)
    VALUES (v_t, v_org, v_winner, 'Open', '1st', 5000, 'approved', now()) RETURNING id INTO v_r;

  v_res := settle_prize_award(v_f, 970001, true, 5000, NULL, NULL);
  SELECT * INTO v_award FROM prize_awards WHERE id = v_f;
  IF NOT (v_res->>'paid_after_failed')::boolean OR NOT (v_res->>'booked')::boolean
     OR v_award.status <> 'paid' OR v_award.payment_id IS NULL OR v_award.failure_reason IS NOT NULL THEN
    RAISE EXCEPTION 'M4 FAIL: late paid award not booked: % / %', v_res, row_to_json(v_award);
  END IF;
  SELECT * INTO v_award FROM prize_awards WHERE id = v_r;
  IF v_award.status <> 'failed' OR v_award.failure_reason <> 'superseded_by_late_paid' THEN
    RAISE EXCEPTION 'M4 FAIL: the re-entered award was not stopped: %', row_to_json(v_award);
  END IF;

  v_t := pg_temp.tournament(v_org, 1, 10);
  v_f := pg_temp.failed_award(v_t, v_org, v_winner, 970002);
  INSERT INTO prize_awards (tournament_id, organization_id, player_id, category, place, amount_cents, approval, reviewed_at, status, chip_send_instruction_id)
    VALUES (v_t, v_org, v_winner, 'Open', '1st', 5000, 'approved', now(), 'processing', 970003) RETURNING id INTO v_r;
  v_res := settle_prize_award(v_f, 970002, true, 5000, NULL, NULL);
  IF NOT (v_res->>'paid_after_failed')::boolean OR (v_res->>'booked')::boolean
     OR v_res->>'retry_status' <> 'processing'
     OR (SELECT status FROM prize_awards WHERE id = v_f) <> 'failed'
     OR EXISTS (SELECT 1 FROM payments WHERE tournament_id = v_t AND type = 'player_prize') THEN
    RAISE EXCEPTION 'M4 FAIL: a late paid beside an award in flight: %', v_res;
  END IF;
  RAISE NOTICE 'M4 PASS — a late paid award is booked and its unsent re-entry failed; one in flight is reported';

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
