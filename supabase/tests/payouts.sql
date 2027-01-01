-- =============================================================================
-- DB regression test for payouts and its functions (#1118):
--   PO1 request_early_payout writes a request in the lowest free slot for an
--       owner; refuses a non-owner, a blank reason, more than the cap, less
--       than the minimum
--   PO2 review_payout_request: a rejection needs a note and frees the slot;
--       approval writes one transfer to the organizer's verified account for
--       the request's amount; a second review, a missing request and a
--       caller without platform.payout.review are refused
--   PO3 queue_payout retries a failed transfer under the same request: the
--       old row is superseded, the request keeps its slot; it refuses a
--       request not approved and one whose transfer is live
--   PO4 the automatic payout: refused before the end; once ended, queued to
--       the recipient for what is available, one live at a time;
--       tournament_payout_recipient is an accepted beneficiary
--   PO5 claim_payout_send moves a pending payout to processing once
--   PO6 CHECKs and indexes: a failed payout needs its reason, processing
--       needs sent_at, only a failed or paid payout is superseded, one
--       transfer per request unless failed
--   PO7 RLS: the organizing organization's and the recipient's payout.read
--       staff and platform admins read payouts; others don't; no client
--       writes
--   PO8 replacing a payout account a payout points at masks the old row
--       (**** and the last four, redacted_at, inactive); one no payout
--       points at is deleted
--
--   PO9 once the tournament has ended: no new early payout, no approval and
--       no retry of a failed early transfer (tournament_ended);
--       close_unreviewed_early_payout_requests closes a pending request
--       once, with no reviewer, and its amount is available again; a
--       request before the end, an approved one and one on a cancelled
--       tournament are left alone; no client can call it
--
-- organization_documents_due_for_purge is in
-- organization_document_retention.sql.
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

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := pg_temp.checkout(p_payer, p_t, VARIADIC p_players);
BEGIN
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
END $$;

CREATE FUNCTION pg_temp.payable_org(p_name text, p_owner uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := test.organization(p_name);
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organizer_agreement_acceptances (organization_id, version)
  VALUES (v_org, current_organizer_agreement_version());
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder,
                                          account_number, status, is_active, gateway_bank_account_id, checked_at)
  VALUES (v_org, 'Maybank', 'MBBEMYKL', p_name, lpad((abs(hashtext(p_name)) % 1000000000)::text, 10, '1'), 'verified', true,
          abs(hashtext(p_name)), now());
  PERFORM test.grant(p_owner, 'owner', v_org);
  RETURN v_org;
END $$;

CREATE FUNCTION pg_temp.end_tournament(p_t uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.reschedule_tournament_id', p_t::text, true);
  UPDATE tournaments
  SET start_date = current_date - 11, end_date = current_date - 10,
      registration_deadline = (current_date - 12)::timestamptz,
      registration_closed_at = LEAST(registration_closed_at, (current_date - 12)::timestamptz),
      published_at = LEAST(published_at, (current_date - 13)::timestamptz)
  WHERE id = p_t;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
END $$;

DO $$
DECLARE
  v_owner  uuid := test.account('po-owner@test.local', 'Po', 'Owner');
  v_other  uuid := test.account('po-other@test.local', 'Po', 'Other');
  v_rival  uuid := test.account('po-rival@test.local', 'Po', 'Rival');
  v_admin  uuid := test.admin();
  v_org    uuid;
  v_ben    uuid;
  v_rorg   uuid;
  v_a      uuid := pg_temp.family('po-a@test.local');
  v_b      uuid := pg_temp.family('po-b@test.local');
  v_t      uuid;
  v_t2     uuid;
  v_t3     uuid;
  v_t4     uuid;
  v_r1     integer;
  v_r2     integer;
  v_r3     integer;
  v_r4     integer;
  v_r5     integer;
  v_closed integer[];
  v_res    jsonb;
  v_pay    uuid;
  v_pay2   uuid;
  v_auto   uuid;
  v_n      integer;
  v_all    integer;
  v_bank   uuid;
BEGIN
  v_org  := pg_temp.payable_org('PO ORG', v_owner);
  v_ben  := pg_temp.payable_org('PO BEN', v_other);
  v_rorg := pg_temp.payable_org('PO RIVAL', v_rival);
  SELECT id INTO v_bank FROM organization_bank_accounts WHERE organization_id = v_org;
  v_t := pg_temp.tournament(v_org, 'PO OPEN', 4000);
  PERFORM pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  PERFORM pg_temp.paid(v_b, v_t, test.player_of(v_b), pg_temp.dependent_of(v_b));

  -- ===== PO1: request_early_payout ==========================================
  PERFORM pg_temp.expect_error('PO1 not owner',
    pg_temp.error_of(format('SELECT request_early_payout(%L, %L, 1500, ''Deposit'')', v_t, v_other)), '%PAYOUT_FORBIDDEN%');
  PERFORM pg_temp.expect_error('PO1 blank reason',
    pg_temp.error_of(format('SELECT request_early_payout(%L, %L, 1500, ''  '')', v_t, v_owner)), 'P0001%EARLY_PAYOUT_INVALID%');
  PERFORM pg_temp.expect_error('PO1 over cap',
    pg_temp.error_of(format('SELECT request_early_payout(%L, %L, 99999999, ''Deposit'')', v_t, v_owner)), 'P0001%EARLY_PAYOUT_EXCEEDS_CAP%');
  PERFORM pg_temp.expect_error('PO1 under minimum',
    pg_temp.error_of(format('SELECT request_early_payout(%L, %L, 999, ''Deposit'')', v_t, v_owner)), 'P0001%PAYOUT_BELOW_MINIMUM%');
  v_r1 := request_early_payout(v_t, v_owner, 1500, '  Deposit  ');
  IF (SELECT (request_seq, status, reason, requested_by) FROM early_payout_requests WHERE id = v_r1)
     IS DISTINCT FROM (1::smallint, 'pending'::approval_status, 'Deposit'::text, v_owner) THEN
    RAISE EXCEPTION 'PO1 FAIL: the request should take slot 1, pending, with the trimmed reason';
  END IF;
  RAISE NOTICE 'PO1 PASS — an owner files a request in the first slot; bad requests are refused';

  -- ===== PO2: review_payout_request =========================================
  PERFORM pg_temp.expect_error('PO2 not admin',
    pg_temp.error_of(format('SELECT review_payout_request(%s, %L, ''approve'', NULL)', v_r1, v_owner)), '%');
  PERFORM pg_temp.expect_error('PO2 reject without note',
    pg_temp.error_of(format('SELECT review_payout_request(%s, %L, ''reject'', ''  '')', v_r1, v_admin)), '22023%');
  PERFORM pg_temp.expect_error('PO2 missing',
    pg_temp.error_of(format('SELECT review_payout_request(%s, %L, ''approve'', NULL)', 2147483647, v_admin)), 'P0002%');
  v_res := review_payout_request(v_r1, v_admin, 'reject', 'Send the invoice');
  IF v_res->>'status' <> 'rejected' OR v_res->>'payout_id' IS NOT NULL
     OR EXISTS (SELECT 1 FROM payouts WHERE early_payout_request_id = v_r1) THEN
    RAISE EXCEPTION 'PO2 FAIL: a rejection writes no transfer, got %', v_res;
  END IF;
  PERFORM pg_temp.expect_error('PO2 twice',
    pg_temp.error_of(format('SELECT review_payout_request(%s, %L, ''approve'', NULL)', v_r1, v_admin)), 'P0001%PAYOUT_ALREADY_REVIEWED%');
  v_r2 := request_early_payout(v_t, v_owner, 2000, 'Venue');
  IF (SELECT request_seq FROM early_payout_requests WHERE id = v_r2) <> 1 THEN
    RAISE EXCEPTION 'PO2 FAIL: a rejected request should free its slot';
  END IF;
  v_res := review_payout_request(v_r2, v_admin, 'approve', NULL);
  v_pay := (v_res->>'payout_id')::uuid;
  IF (SELECT (tournament_id, recipient_org_id, recipient_org_bank_acc_id, amount_cents, status, requested_by)
      FROM payouts WHERE id = v_pay)
     IS DISTINCT FROM (v_t, v_org, v_bank, 2000, 'pending'::payout_status, v_admin)
     OR (SELECT status FROM early_payout_requests WHERE id = v_r2) <> 'approved' THEN
    RAISE EXCEPTION 'PO2 FAIL: approval should write one pending transfer to the verified account';
  END IF;
  RAISE NOTICE 'PO2 PASS — reject needs a note and frees the slot; approve writes the transfer';

  -- ===== PO3: retry under the same request ==================================
  PERFORM pg_temp.expect_error('PO3 live',
    pg_temp.error_of(format('SELECT queue_payout(%L, NULL, %L, %s)', v_t, v_admin, v_r2)), 'P0001%request_already_paid_or_in_flight%');
  PERFORM pg_temp.expect_error('PO3 not approved',
    pg_temp.error_of(format('SELECT queue_payout(%L, NULL, %L, %s)', v_t, v_admin, v_r1)), 'P0001%request_not_approved%');
  UPDATE payouts SET status = 'failed', failure_reason = 'Bank rejected', processed_at = now() WHERE id = v_pay;
  v_pay2 := queue_payout(v_t, NULL, v_admin, v_r2);
  IF (SELECT superseded_by FROM payouts WHERE id = v_pay) IS DISTINCT FROM v_pay2
     OR (SELECT (early_payout_request_id, amount_cents, status) FROM payouts WHERE id = v_pay2)
        IS DISTINCT FROM (v_r2, 2000, 'pending'::payout_status)
     OR (SELECT count(*) FROM early_payout_requests WHERE tournament_id = v_t AND status <> 'rejected') <> 1 THEN
    RAISE EXCEPTION 'PO3 FAIL: the retry should supersede the failed transfer and keep the one slot';
  END IF;
  RAISE NOTICE 'PO3 PASS — a failed transfer is retried under its request, which keeps its slot';

  -- ===== PO5: claim =========================================================
  IF claim_payout_send(v_pay2) IS NOT NULL THEN
    RAISE EXCEPTION 'PO5 FAIL: a pending payout should be claimable';
  END IF;
  IF (SELECT (status, sent_at IS NOT NULL) FROM payouts WHERE id = v_pay2)
     IS DISTINCT FROM ('processing'::payout_status, true) THEN
    RAISE EXCEPTION 'PO5 FAIL: a claimed payout should be processing with sent_at';
  END IF;
  IF claim_payout_send(v_pay2) IS DISTINCT FROM 'not_claimable' THEN
    RAISE EXCEPTION 'PO5 FAIL: a payout should be claimed once';
  END IF;
  RAISE NOTICE 'PO5 PASS — a pending payout is claimed once';

  -- ===== PO6: CHECKs and indexes ============================================
  PERFORM pg_temp.expect_error('PO6 failed without reason',
    pg_temp.error_of(format('UPDATE payouts SET status = ''failed'', processed_at = now() WHERE id = %L', v_pay2)), '23514%chk_payouts_failure_reason%');
  PERFORM pg_temp.expect_error('PO6 processing without sent_at',
    pg_temp.error_of(format('UPDATE payouts SET sent_at = NULL WHERE id = %L', v_pay2)), '23514%chk_payouts_sent_at%');
  PERFORM pg_temp.expect_error('PO6 superseded live',
    pg_temp.error_of(format('UPDATE payouts SET superseded_by = %L WHERE id = %L', v_pay, v_pay2)), '23514%chk_payouts_superseded_failed%');
  PERFORM pg_temp.expect_error('PO6 second transfer',
    pg_temp.error_of(format('INSERT INTO payouts (tournament_id, recipient_org_id, early_payout_request_id, amount_cents) VALUES (%L, %L, %s, 1000)', v_t, v_org, v_r2)),
    '23505%uq_payouts_per_early_request%');
  RAISE NOTICE 'PO6 PASS — failure reason, sent_at, superseding and one transfer per request are checked';

  -- ===== PO4: the automatic payout ==========================================
  v_t2 := pg_temp.tournament(v_org, 'PO SECOND', 4000);
  UPDATE tournament_details SET beneficiary_organization_id = v_ben, beneficiary_accepted_at = now() WHERE tournament_id = v_t2;
  PERFORM pg_temp.paid(v_a, v_t2, test.player_of(v_a), pg_temp.dependent_of(v_a));
  PERFORM pg_temp.expect_error('PO4 not ended',
    pg_temp.error_of(format('SELECT queue_payout(%L, NULL, NULL)', v_t2)), 'P0001%tournament_not_ended%');
  PERFORM pg_temp.end_tournament(v_t2);
  IF tournament_payout_recipient(v_t2) <> v_ben THEN
    RAISE EXCEPTION 'PO4 FAIL: an accepted beneficiary should be the recipient';
  END IF;
  v_auto := queue_payout(v_t2, NULL, NULL);
  IF (SELECT (recipient_org_id, early_payout_request_id, amount_cents) FROM payouts WHERE id = v_auto)
     IS DISTINCT FROM (v_ben, NULL::integer, available_payout_cents(v_t2, v_auto)) THEN
    RAISE EXCEPTION 'PO4 FAIL: the automatic payout should go to the beneficiary for all that is available';
  END IF;
  IF queue_payout(v_t2, NULL, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'PO4 FAIL: a second automatic payout should not be queued while one is live';
  END IF;
  RAISE NOTICE 'PO4 PASS — automatic payout after the end, to the beneficiary, one live at a time';

  -- ===== PO7: RLS ===========================================================
  SELECT count(*) INTO v_all FROM payouts;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM payouts;
  IF v_n <> 3 THEN RESET ROLE; RAISE EXCEPTION 'PO7 FAIL: the organizer should read its 3 payouts, read %', v_n; END IF;
  BEGIN
    UPDATE payouts SET amount_cents = 1 WHERE id = v_auto;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM payouts;
  IF v_n <> 1 THEN RESET ROLE; RAISE EXCEPTION 'PO7 FAIL: the beneficiary should read the payout it receives, read %', v_n; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rival, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM payouts;
  IF v_n <> 0 THEN RESET ROLE; RAISE EXCEPTION 'PO7 FAIL: another organization read % payouts', v_n; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM payouts;
  IF v_n <> v_all THEN RESET ROLE; RAISE EXCEPTION 'PO7 FAIL: a platform admin should read all % payouts, read %', v_all, v_n; END IF;
  RESET ROLE;
  IF (SELECT amount_cents FROM payouts WHERE id = v_auto) = 1 THEN
    RAISE EXCEPTION 'PO7 FAIL: a client update went through';
  END IF;
  RAISE NOTICE 'PO7 PASS — organizer, recipient and admins read payouts; others don''t; no client writes';

  -- ===== PO8: replacing a payout account ===================================
  PERFORM set_organization_bank_account(v_org, 'CIBBMYKL', 'CIMB', 'PO ORG', '700000000001', v_owner);
  IF (SELECT (account_number::text, redacted_at IS NOT NULL, is_active) FROM organization_bank_accounts WHERE id = v_bank)
     IS DISTINCT FROM ('****' || right((SELECT lpad((abs(hashtext('PO ORG')) % 1000000000)::text, 10, '1')), 4), true, false) THEN
    RAISE EXCEPTION 'PO8 FAIL: an account a payout points at should be masked, got %',
      (SELECT (account_number, redacted_at, is_active) FROM organization_bank_accounts WHERE id = v_bank);
  END IF;
  SELECT id INTO v_bank FROM organization_bank_accounts WHERE organization_id = v_rorg;
  PERFORM set_organization_bank_account(v_rorg, 'CIBBMYKL', 'CIMB', 'PO RIVAL', '700000000002', v_rival);
  IF EXISTS (SELECT 1 FROM organization_bank_accounts WHERE id = v_bank) THEN
    RAISE EXCEPTION 'PO8 FAIL: an account no payout points at should be deleted';
  END IF;
  RAISE NOTICE 'PO8 PASS — a replaced account is masked when a payout points at it, deleted otherwise';

  -- ===== PO9: early payouts end with the tournament =========================
  UPDATE organization_bank_accounts
  SET status = 'verified', gateway_bank_account_id = 970001, checked_at = now()
  WHERE organization_id = v_org AND is_active;
  v_t3 := pg_temp.tournament(v_org, 'PO THIRD', 4000);
  PERFORM pg_temp.paid(v_a, v_t3, test.player_of(v_a), pg_temp.dependent_of(v_a));
  v_r3 := request_early_payout(v_t3, v_owner, 1500, 'Deposit');
  v_res := review_payout_request(v_r3, v_admin, 'approve', NULL);
  UPDATE payouts SET status = 'failed', failure_reason = 'Bank rejected', processed_at = now()
  WHERE id = (v_res->>'payout_id')::uuid;
  v_r4 := request_early_payout(v_t3, v_owner, 1500, 'Venue');
  IF EXISTS (SELECT 1 FROM close_unreviewed_early_payout_requests() c WHERE c IN (v_r3, v_r4)) THEN
    RAISE EXCEPTION 'PO9 FAIL: a request was closed before the tournament ended';
  END IF;

  PERFORM pg_temp.end_tournament(v_t3);
  v_n := available_payout_cents(v_t3);
  IF early_payout_problem(v_t3) IS DISTINCT FROM 'tournament_ended' THEN
    RAISE EXCEPTION 'PO9 FAIL: an ended tournament should block early payouts, got %', early_payout_problem(v_t3);
  END IF;
  PERFORM pg_temp.expect_error('PO9 request',
    pg_temp.error_of(format('SELECT request_early_payout(%L, %L, 1500, ''Late'')', v_t3, v_owner)), 'P0001%EARLY_PAYOUT_NOT_ALLOWED: tournament_ended%');
  PERFORM pg_temp.expect_error('PO9 approve',
    pg_temp.error_of(format('SELECT review_payout_request(%s, %L, ''approve'', NULL)', v_r4, v_admin)), 'P0001%EARLY_PAYOUT_NOT_ALLOWED: tournament_ended%');
  PERFORM pg_temp.expect_error('PO9 retry',
    pg_temp.error_of(format('SELECT queue_payout(%L, NULL, NULL, %s)', v_t3, v_r3)), 'P0001%EARLY_PAYOUT_NOT_ALLOWED: tournament_ended%');

  v_t4 := pg_temp.tournament(v_org, 'PO FOURTH', 4000);
  PERFORM pg_temp.paid(v_a, v_t4, test.player_of(v_a), pg_temp.dependent_of(v_a));
  v_r5 := request_early_payout(v_t4, v_owner, 1500, 'Venue');
  PERFORM pg_temp.end_tournament(v_t4);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t4;

  SELECT array_agg(c) INTO v_closed FROM close_unreviewed_early_payout_requests() c;
  IF v_closed IS DISTINCT FROM ARRAY[v_r4]
     OR (SELECT (status, reviewed_by, review_note) FROM early_payout_requests WHERE id = v_r4)
        IS DISTINCT FROM ('rejected'::approval_status, NULL::uuid, 'The tournament ended before this request was reviewed.'::text)
     OR (SELECT reviewed_at FROM early_payout_requests WHERE id = v_r4) IS NULL
     OR (SELECT status FROM early_payout_requests WHERE id = v_r3) <> 'approved'
     OR (SELECT status FROM early_payout_requests WHERE id = v_r5) <> 'pending' THEN
    RAISE EXCEPTION 'PO9 FAIL: only the unreviewed request should be closed, got %', v_closed;
  END IF;
  IF available_payout_cents(v_t3) <> v_n + 1500 THEN
    RAISE EXCEPTION 'PO9 FAIL: the closed request''s amount should be available, got % after %', available_payout_cents(v_t3), v_n;
  END IF;
  IF (SELECT available_cents FROM list_payable_tournaments(3, 1000) WHERE tournament_id = v_t3) IS DISTINCT FROM v_n + 1500 THEN
    RAISE EXCEPTION 'PO9 FAIL: the automatic payout should be for the full amount';
  END IF;
  IF EXISTS (SELECT 1 FROM close_unreviewed_early_payout_requests()) THEN
    RAISE EXCEPTION 'PO9 FAIL: a request was closed twice';
  END IF;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM close_unreviewed_early_payout_requests();
    RESET ROLE; RAISE EXCEPTION 'PO9 FAIL: a client closed early payout requests';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'PO9 PASS — no early payout after the end; an unreviewed request is closed and paid in the automatic payout';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
