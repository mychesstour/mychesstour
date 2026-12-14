-- =============================================================================
-- DB money-state regression test for organizer payouts (#520, #521, #522):
--   * available_payout_cents, queue_payout, settle_payout (006_payment_functions.sql)
--   * request_early_payout, early_payout_cap, early_payout_problem (#521)
--   * the payouts unique indexes (002_indexes.sql)
--   * tournament_payout_summary draining on a settled payout
--   * tournament_end_instant, list_payable_tournaments: the automatic sweep (#522)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations and seed. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it builds throwaway fixtures and persists NOTHING. A
-- failing assertion RAISEs an exception (and rolls back); on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
--
-- Pricing: entry RM100 (10000c), commission_rate 8 (the default, borne by the
-- organizer) => a paid registration is gross 10000 / fee 800 / net 9200.
-- =============================================================================

BEGIN;

-- A registration payment is a line item on a checkout attempt (#506).
CREATE FUNCTION pg_temp.new_attempt(p_tournament uuid, p_payer uuid, p_total integer)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament, p_payer, p_total, now() + interval '10 minutes')
  RETURNING id;
$$;

-- A tournament with a declared RM500 prize pool and one paid registration (net 9200).
CREATE FUNCTION pg_temp.paid_tournament(p_org uuid, p_player uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t   uuid;
  v_res jsonb;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'PAYOUT T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    '{"categories": [{"name": "Open", "funding": {"source": "sponsor", "funder_name": "Acme"}, "entries": [{"place": "1st", "amount_cents": 50000}]}], "special": [], "distribution": "organizer"}',
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;

  v_res := create_registration_with_payment(p_player, v_t, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
  RETURN v_t;
END $$;

DO $$
DECLARE
  v_owner_role integer;
  v_org   uuid;
  v_ben   uuid;
  v_org_owner uuid;  v_org_owner_auth uuid := gen_random_uuid();
  v_ben_owner uuid;
  v_player uuid;
  v_player2 uuid;
  v_t     uuid;
  v_id    uuid;
  v_id2   uuid;
  v_res   jsonb;
  v_reg   uuid;
  v_refund uuid;
  v_req   uuid;
  v_count integer;
  v_row   tournament_payout_summary%ROWTYPE;
  v_po    payouts;
  v_ledger payments;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';

  INSERT INTO users (id, auth_user_id, email, first_name, last_name)
    VALUES (v_org_owner_auth, v_org_owner_auth, 'po-owner@test.local', 'O', 'T') RETURNING id INTO v_org_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('po-ben@test.local', 'B', 'T') RETURNING id INTO v_ben_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('po-player@test.local', 'P', 'T') RETURNING id INTO v_player;
  INSERT INTO users (email, first_name, last_name) VALUES ('po-player2@test.local', 'Q', 'T') RETURNING id INTO v_player2;

  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('PO ORG', 'org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_org;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('PO BEN', 'ben@test.local', 'society', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_ben;

  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100000001', 'verified', 920001, now()),
           (v_ben, 'Maybank', 'MBBEMYKL', 'Ben', '514100000002', 'verified', 920002, now());

  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES
    (v_org, v_org_owner, v_owner_role),
    (v_ben, v_ben_owner, v_owner_role);

  -- ===== 1: available = net payout, unaffected by a declared prize pool =====
  v_t := pg_temp.paid_tournament(v_org, v_player);
  -- The pool is declared on the tournament above; here it is also funded and part-paid.
  INSERT INTO payments (type, tournament_id, organization_id, gross_amount_cents, net_amount_cents, status, paid_at)
    VALUES ('prize_funding', v_t, v_org, 500000, 500000, 'paid', now()),
           ('player_prize',  v_t, v_org,   3000,   3000, 'paid', now());

  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_payout_cents <> 9200 THEN
    RAISE EXCEPTION '1 FAIL: net_payout_cents=% (expected 9200; prizes must not reduce it)', v_row.net_payout_cents;
  END IF;
  IF available_payout_cents(v_t) <> 9200 THEN
    RAISE EXCEPTION '1 FAIL: available=% (expected 9200)', available_payout_cents(v_t);
  END IF;
  RAISE NOTICE '1 PASS — available equals net payout; prize money does not touch it';

  -- ===== 2: an in-flight payout reserves available, not net_payout ===========
  v_id := queue_payout(v_t, 'automatic', 4000, v_org_owner);
  IF available_payout_cents(v_t) <> 5200 THEN
    RAISE EXCEPTION '2 FAIL: available=% (expected 5200 with 4000 in flight)', available_payout_cents(v_t);
  END IF;
  IF available_payout_cents(v_t, v_id) <> 9200 THEN
    RAISE EXCEPTION '2 FAIL: available excluding self=% (expected 9200)', available_payout_cents(v_t, v_id);
  END IF;
  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_payout_cents <> 9200 THEN
    RAISE EXCEPTION '2 FAIL: net_payout_cents=% (a pending payout must not move it)', v_row.net_payout_cents;
  END IF;
  RAISE NOTICE '2 PASS — in-flight payout reserves available only';

  -- ===== 3: settling books one ledger row and drains the balance =============
  UPDATE payouts SET amount_cents = 9200 WHERE id = v_id;
  v_res := settle_payout(v_id, 5001, true, 9200, 'https://receipt.test/1', NULL);
  IF (v_res->>'over_payout')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION '3 FAIL: unexpected over_payout: %', v_res;
  END IF;
  SELECT count(*) INTO v_count FROM payments WHERE tournament_id = v_t AND type = 'organizer_payout';
  IF v_count <> 1 THEN RAISE EXCEPTION '3 FAIL: ledger rows=% (expected 1)', v_count; END IF;

  SELECT * INTO v_ledger FROM payments WHERE tournament_id = v_t AND type = 'organizer_payout';
  IF v_ledger.gross_amount_cents <> 9200 OR v_ledger.net_amount_cents <> 9200
     OR v_ledger.platform_fee_cents <> 0 THEN
    RAISE EXCEPTION '3 FAIL: ledger amounts wrong: gross=% net=% fee=%',
      v_ledger.gross_amount_cents, v_ledger.net_amount_cents, v_ledger.platform_fee_cents;
  END IF;
  IF v_ledger.status <> 'paid'
     OR v_ledger.payment_method <> 'chip_send' OR v_ledger.user_id IS NOT NULL OR v_ledger.paid_at IS NULL THEN
    RAISE EXCEPTION '3 FAIL: ledger metadata wrong: status=% method=%', v_ledger.status, v_ledger.payment_method;
  END IF;

  SELECT * INTO v_po FROM payouts WHERE id = v_id;
  IF v_po.status <> 'paid' OR v_po.payment_id <> v_ledger.id OR v_po.processed_at IS NULL
     OR v_po.settled_amount_cents <> 9200 OR v_po.chip_receipt_url <> 'https://receipt.test/1'
     OR v_po.chip_send_instruction_id <> 5001 THEN
    RAISE EXCEPTION '3 FAIL: payout not stamped correctly';
  END IF;

  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_payout_cents <> 0 THEN
    RAISE EXCEPTION '3 FAIL: net_payout_cents=% (expected 0)', v_row.net_payout_cents;
  END IF;
  RAISE NOTICE '3 PASS — settle booked one ledger row and drained the balance';

  -- ===== 5: a duplicate settle is a no-op ====================================
  v_res := settle_payout(v_id, 5001, true, 9200, NULL, NULL);
  IF (v_res->>'already_processed')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION '5 FAIL: expected already_processed, got %', v_res;
  END IF;
  SELECT count(*) INTO v_count FROM payments WHERE tournament_id = v_t AND type = 'organizer_payout';
  IF v_count <> 1 THEN RAISE EXCEPTION '5 FAIL: ledger rows=% (expected 1)', v_count; END IF;
  RAISE NOTICE '5 PASS — duplicate settle is an idempotent no-op';

  -- ===== 4: with a beneficiary, the ledger row keeps the ORGANIZING org ======
  INSERT INTO users (email, first_name, last_name)
    SELECT 'po-p4@test.local', 'R', 'T' RETURNING id INTO v_player2;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'PO BEN T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;
  PERFORM nominate_payout_beneficiary(v_t, v_ben, v_org_owner);
  PERFORM accept_payout_nomination(v_t, v_ben_owner);
  v_res := create_registration_with_payment(v_player2, v_t, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);

  v_id := queue_payout(v_t, 'automatic', NULL, v_org_owner);
  SELECT * INTO v_po FROM payouts WHERE id = v_id;
  IF v_po.organization_id <> v_org OR v_po.recipient_organization_id <> v_ben
     OR v_po.bank_account_id <> (SELECT id FROM organization_bank_accounts WHERE organization_id = v_ben) THEN
    RAISE EXCEPTION '4 FAIL: queue_payout did not route to the accepted beneficiary';
  END IF;
  PERFORM settle_payout(v_id, 5002, true, 9200, NULL, NULL);

  SELECT * INTO v_ledger FROM payments WHERE tournament_id = v_t AND type = 'organizer_payout';
  IF v_ledger.organization_id <> v_org THEN
    RAISE EXCEPTION '4 FAIL: ledger organization_id=% (expected the organizing org)', v_ledger.organization_id;
  END IF;
  SELECT count(*) INTO v_count FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_count <> 1 THEN RAISE EXCEPTION '4 FAIL: view split into % groups', v_count; END IF;
  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_payout_cents <> 0 THEN
    RAISE EXCEPTION '4 FAIL: net_payout_cents=% (the GROUP BY trap)', v_row.net_payout_cents;
  END IF;
  RAISE NOTICE '4 PASS — beneficiary paid, organizer balance still drains';

  -- ===== 6: a failed settle books nothing and is terminal ====================
  INSERT INTO users (email, first_name, last_name) VALUES ('po-p6@test.local', 'S', 'T') RETURNING id INTO v_player2;
  v_t := pg_temp.paid_tournament(v_org, v_player2);
  v_id := queue_payout(v_t, 'automatic', NULL, v_org_owner);
  v_res := settle_payout(v_id, 5003, false, NULL, NULL, 'send_instruction_rejected');
  SELECT * INTO v_po FROM payouts WHERE id = v_id;
  IF v_po.status <> 'failed' OR v_po.processed_at IS NULL
     OR v_po.failure_reason <> 'send_instruction_rejected' OR v_po.chip_send_instruction_id <> 5003 THEN
    RAISE EXCEPTION '6 FAIL: failed payout not stamped terminal';
  END IF;
  IF EXISTS (SELECT 1 FROM payments WHERE tournament_id = v_t AND type = 'organizer_payout') THEN
    RAISE EXCEPTION '6 FAIL: a failed payout booked a ledger row';
  END IF;
  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_payout_cents <> 9200 OR available_payout_cents(v_t) <> 9200 THEN
    RAISE EXCEPTION '6 FAIL: failure should release the money: net=% available=%',
      v_row.net_payout_cents, available_payout_cents(v_t);
  END IF;
  -- A late `completed` for a written-off row books nothing but must raise the alarm.
  v_res := settle_payout(v_id, 5003, true, 9200, NULL, NULL);
  IF (v_res->>'already_processed')::boolean IS NOT TRUE OR (v_res->>'paid_after_failed')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION '6 FAIL: paid-after-failed not flagged: %', v_res;
  END IF;
  RAISE NOTICE '6 PASS — failure is terminal, books nothing, releases the money';

  -- ===== 8: one live automatic payout; a failed one may be re-queued =========
  -- v_id above failed, so a retry is a NEW row linked via superseded_by.
  v_id2 := queue_payout(v_t, 'automatic', NULL, v_org_owner);
  IF v_id2 IS NULL OR v_id2 = v_id THEN
    RAISE EXCEPTION '8 FAIL: a failed automatic payout could not be re-queued as a new row';
  END IF;
  IF (SELECT superseded_by FROM payouts WHERE id = v_id) IS DISTINCT FROM v_id2 THEN
    RAISE EXCEPTION '8 FAIL: failed row not linked to its retry';
  END IF;
  -- queue_payout's own answer to a duplicate is NULL ...
  IF queue_payout(v_t, 'automatic', NULL, v_org_owner) IS NOT NULL THEN
    RAISE EXCEPTION '8 FAIL: a second live automatic payout was queued';
  END IF;
  -- ... and the index is the last line of defence against a hand-rolled insert.
  BEGIN
    INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, amount_cents, approval)
      VALUES (v_t, v_org, v_org, 'automatic', 2000, 'approved');
    RAISE EXCEPTION '8 FAIL: a second live automatic payout was inserted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  RAISE NOTICE '8 PASS — uniq_automatic_payout_per_tournament holds while one is in progress; failed may re-queue';

  -- ===== 7: over_payout — refund to zero, then settle a stale in-flight payout
  -- v_id2 is in flight for 9200 when the only registration is fully refunded.
  SELECT r.id INTO v_reg FROM registrations r WHERE r.tournament_id = v_t;
  INSERT INTO refunds (registration_id, refund_amount_cents, reason)
    VALUES (v_reg, 10000, 'tournament_cancelled') RETURNING id INTO v_refund;
  PERFORM settle_refund(v_refund, 'chip-refund-po', true, NULL);

  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_revenue_cents <> 0 THEN
    RAISE EXCEPTION '7 FAIL: precondition, net_revenue_cents=%', v_row.net_revenue_cents;
  END IF;
  v_res := settle_payout(v_id2, 5004, true, 9200, NULL, NULL);
  IF (v_res->>'over_payout')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION '7 FAIL: over_payout not flagged: %', v_res;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM payouts po JOIN payments p ON p.id = po.payment_id
                  WHERE po.id = v_id2 AND po.chip_send_instruction_id = 5004 AND p.status = 'paid') THEN
    RAISE EXCEPTION '7 FAIL: the money left, but no ledger row was booked';
  END IF;
  RAISE NOTICE '7 PASS — over-payout flagged and still booked';

  -- ===== 9b: an unaccepted nomination doesn't redirect queue_payout ==========
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'PO PENDING NOM', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;
  PERFORM nominate_payout_beneficiary(v_t, v_ben, v_org_owner);
  INSERT INTO users (email, first_name, last_name) VALUES ('po-p9@test.local', 'U', 'T') RETURNING id INTO v_player2;
  v_res := create_registration_with_payment(v_player2, v_t, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
  v_id := queue_payout(v_t, 'automatic', NULL, v_org_owner);
  IF (SELECT recipient_organization_id FROM payouts WHERE id = v_id) <> v_org THEN
    RAISE EXCEPTION '9b FAIL: an unaccepted nomination redirected the payout';
  END IF;
  RAISE NOTICE '9b PASS — unaccepted nomination redirects nothing';

  -- ===== Q: queue_payout's refusals ==========================================
  INSERT INTO users (email, first_name, last_name) VALUES ('po-pq@test.local', 'V', 'T') RETURNING id INTO v_player2;
  v_t := pg_temp.paid_tournament(v_org, v_player2);

  -- An explicit amount above what is available is refused, not reduced (#560).
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', 9201, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout above the available balance queued';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_EXCEEDS_AVAILABLE: 9201 cents requested, 9200 cents is available%' THEN RAISE; END IF;
  END;

  -- Exactly what is available is fine.
  v_id := queue_payout(v_t, 'automatic', 9200, v_org_owner);
  IF (SELECT amount_cents FROM payouts WHERE id = v_id) <> 9200 THEN
    RAISE EXCEPTION 'Q FAIL: the full available amount was not queued as asked';
  END IF;
  DELETE FROM payouts WHERE id = v_id;

  BEGIN
    PERFORM queue_payout(v_t, 'automatic', 999, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: below-minimum payout queued';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_BELOW_MINIMUM%' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM queue_payout(v_t, 'early', 2000, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: an early payout went through queue_payout';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_KIND_UNSUPPORTED%' THEN RAISE; END IF;
  END;

  UPDATE organization_bank_accounts SET status = 'pending', verified_at = NULL WHERE organization_id = v_org;
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', NULL, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout queued to an unverified bank account';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_RECIPIENT_INELIGIBLE: bank_account_not_verified%' THEN RAISE; END IF;
  END;
  -- A bad amount is the admin's own mistake, so it is reported before the recipient's.
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', 9201, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout above the available balance queued';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_EXCEEDS_AVAILABLE%' THEN RAISE; END IF;
  END;
  UPDATE organization_bank_accounts SET status = 'verified', verified_at = now() WHERE organization_id = v_org;

  UPDATE organizations SET agreement_version = '2020-01-01' WHERE id = v_org;
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', NULL, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout queued on a stale agreement';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_RECIPIENT_INELIGIBLE: agreement_not_current%' THEN RAISE; END IF;
  END;
  UPDATE organizations SET agreement_version = current_organizer_agreement_version() WHERE id = v_org;

  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_org_owner, 'Venue fell through') RETURNING id INTO v_req;
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', NULL, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout queued during a pending cancellation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_BLOCKED: cancellation_pending%' THEN RAISE; END IF;
  END;
  DELETE FROM tournament_cancellation_requests WHERE id = v_req;

  SELECT r.id INTO v_reg FROM registrations r WHERE r.tournament_id = v_t;
  INSERT INTO refunds (registration_id, refund_amount_cents, reason)
    VALUES (v_reg, 10000, 'tournament_cancelled') RETURNING id INTO v_refund;
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', NULL, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout queued with a live refund outstanding';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_BLOCKED: refund_pending%' THEN RAISE; END IF;
  END;
  DELETE FROM refunds WHERE id = v_refund;

  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  BEGIN
    PERFORM queue_payout(v_t, 'automatic', NULL, v_org_owner);
    RAISE EXCEPTION 'Q FAIL: payout queued on a cancelled tournament';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_BLOCKED: tournament_cancelled%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'Q PASS — every queue_payout refusal holds';

  -- ===== R: the read helpers ================================================
  -- Overview: an organizer sees its own; a beneficiary sees only what it accepted.
  INSERT INTO users (email, first_name, last_name) VALUES ('po-pr@test.local', 'W', 'T') RETURNING id INTO v_player2;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'PO READ T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_id2;
  PERFORM nominate_payout_beneficiary(v_id2, v_ben, v_org_owner);

  IF NOT EXISTS (SELECT 1 FROM list_pending_payout_nominations(v_ben) n WHERE n.tournament_id = v_id2) THEN
    RAISE EXCEPTION 'R FAIL: pending nomination not listed for the nominee';
  END IF;
  IF EXISTS (SELECT 1 FROM list_organization_payout_overview(v_ben) o WHERE o.tournament_id = v_id2) THEN
    RAISE EXCEPTION 'R FAIL: an unaccepted nomination exposed the tournament to the nominee';
  END IF;

  PERFORM accept_payout_nomination(v_id2, v_ben_owner);
  IF EXISTS (SELECT 1 FROM list_pending_payout_nominations(v_ben) n WHERE n.tournament_id = v_id2) THEN
    RAISE EXCEPTION 'R FAIL: an accepted nomination is still listed as pending';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM list_organization_payout_overview(v_ben) o
    WHERE o.tournament_id = v_id2 AND o.is_beneficiary AND o.recipient_organization_id = v_ben
  ) THEN
    RAISE EXCEPTION 'R FAIL: the beneficiary cannot see the tournament it accepted';
  END IF;

  v_res := create_registration_with_payment(v_player2, v_id2, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
  IF (SELECT o.available_cents FROM list_organization_payout_overview(v_org) o WHERE o.tournament_id = v_id2) <> 9200 THEN
    RAISE EXCEPTION 'R FAIL: overview available_cents wrong';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM list_admin_payout_candidates() c
    WHERE c.tournament_id = v_id2 AND c.available_cents = 9200 AND c.is_beneficiary
      AND c.block_reason IS NULL AND c.recipient_problem IS NULL
  ) THEN
    RAISE EXCEPTION 'R FAIL: payable tournament missing from the admin candidates';
  END IF;

  -- A live automatic payout takes it off the list.
  PERFORM queue_payout(v_id2, 'automatic', NULL, v_org_owner);
  IF EXISTS (SELECT 1 FROM list_admin_payout_candidates() c WHERE c.tournament_id = v_id2) THEN
    RAISE EXCEPTION 'R FAIL: a tournament with a live automatic payout is still a candidate';
  END IF;
  RAISE NOTICE 'R PASS — overview, nominations and admin candidates';

  -- ===== W: clients have no write path to payouts ============================
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_org_owner_auth, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, amount_cents, approval)
      VALUES (v_t, v_org, v_org, 'automatic', 2000, 'approved');
    RAISE EXCEPTION 'W FAIL: an org owner inserted a payout directly';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'W PASS — org owner cannot insert a payout through PostgREST';
END $$;

-- =============================================================================
-- EARLY PAYOUTS (#521): request_early_payout, early_payout_cap/_problem and the
-- request_seq index.
-- =============================================================================

-- A published tournament whose registration has closed, with p_players paid
-- registrations (net 9200 each). Optionally nominates a beneficiary first, since
-- the nomination freezes at the first paid registration.
CREATE FUNCTION pg_temp.closed_tournament(p_org uuid, p_players integer, p_nominate uuid DEFAULT NULL, p_nominator uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t      uuid;
  v_player uuid;
  v_res    jsonb;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'EARLY T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;

  IF p_nominate IS NOT NULL THEN
    PERFORM nominate_payout_beneficiary(v_t, p_nominate, p_nominator);
  END IF;

  FOR i IN 1..p_players LOOP
    INSERT INTO users (email, first_name, last_name)
      VALUES ('early-' || gen_random_uuid() || '@test.local', 'E', 'T') RETURNING id INTO v_player;
    v_res := create_registration_with_payment(v_player, v_t, 'standard', 10000);
    PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
  END LOOP;

  -- now() is the transaction's start, so "closed" has to be strictly before it.
  UPDATE tournaments SET registration_closed_at = now() - interval '1 minute' WHERE id = v_t;
  RETURN v_t;
END $$;

-- Asserts that request_early_payout refuses with a message starting p_expected.
CREATE FUNCTION pg_temp.expect_early_refusal(p_label text, p_t uuid, p_user uuid, p_amount integer, p_expected text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM request_early_payout(p_t, p_user, p_amount, 'Venue deposit');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE p_expected || '%' THEN
      RETURN;
    END IF;
    RAISE EXCEPTION '% FAIL: expected "%", got "%"', p_label, p_expected, SQLERRM;
  END;
  RAISE EXCEPTION '% FAIL: early payout accepted, expected "%"', p_label, p_expected;
END $$;

DO $$
DECLARE
  v_owner_role integer;
  v_admin_role integer;
  v_org      uuid;
  v_ben      uuid;
  v_owner    uuid;
  v_admin    uuid;
  v_ben_owner uuid;
  v_t        uuid;
  v_id       uuid;
  v_id2      uuid;
  v_reg      uuid;
  v_refund   uuid;
  v_req      uuid;
  v_po       payouts;
  v_cap      record;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';
  SELECT id INTO v_admin_role FROM roles WHERE name = 'admin' AND scope = 'organization';

  INSERT INTO users (email, first_name, last_name) VALUES ('ep-owner@test.local', 'O', 'E') RETURNING id INTO v_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('ep-admin@test.local', 'A', 'E') RETURNING id INTO v_admin;
  INSERT INTO users (email, first_name, last_name) VALUES ('ep-ben@test.local', 'B', 'E') RETURNING id INTO v_ben_owner;

  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('EP ORG', 'ep-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_org;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('EP BEN', 'ep-ben-org@test.local', 'society', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_ben;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100000101', 'verified', 930001, now()),
           (v_ben, 'Maybank', 'MBBEMYKL', 'Ben', '514100000102', 'verified', 930002, now());
  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES
    (v_org, v_owner, v_owner_role),
    (v_org, v_admin, v_admin_role),
    (v_ben, v_ben_owner, v_owner_role);

  -- ===== E1: a request reserves its amount and waits for review =============
  -- Two players: net revenue 18400, so the 50% ceiling is 9200.
  v_t := pg_temp.closed_tournament(v_org, 2);
  SELECT * INTO v_cap FROM early_payout_cap(v_t);
  IF v_cap.net_revenue_cents <> 18400 OR v_cap.ceiling_cents <> 9200 OR v_cap.cap_cents <> 9200 THEN
    RAISE EXCEPTION 'E1 FAIL: cap arithmetic wrong: %', row_to_json(v_cap);
  END IF;
  -- The organizer's overview offers it before they ask.
  IF NOT EXISTS (
    SELECT 1 FROM list_organization_payout_overview(v_org) o
    WHERE o.tournament_id = v_t AND o.early_payout_cap_cents = 9200 AND o.early_payout_problem IS NULL
  ) THEN
    RAISE EXCEPTION 'E1 FAIL: overview does not offer the early payout';
  END IF;

  v_id := request_early_payout(v_t, v_owner, 4000, '  Venue deposit  ');
  SELECT * INTO v_po FROM payouts WHERE id = v_id;
  IF v_po.kind <> 'early' OR v_po.request_seq <> 1 OR v_po.approval <> 'pending'
     OR v_po.status <> 'pending' OR v_po.amount_cents <> 4000 OR v_po.reason <> 'Venue deposit'
     OR v_po.recipient_organization_id <> v_org OR v_po.organization_id <> v_org
     OR v_po.bank_account_id IS DISTINCT FROM (SELECT id FROM organization_bank_accounts WHERE organization_id = v_org)
     OR v_po.requested_by <> v_owner THEN
    RAISE EXCEPTION 'E1 FAIL: early payout row wrong: %', row_to_json(v_po);
  END IF;
  IF available_payout_cents(v_t) <> 14400 THEN
    RAISE EXCEPTION 'E1 FAIL: a pending request must reserve its amount: available=%', available_payout_cents(v_t);
  END IF;
  RAISE NOTICE 'E1 PASS — request created pending review, amount reserved';

  -- ===== E2: one live request at a time =====================================
  PERFORM pg_temp.expect_early_refusal('E2', v_t, v_owner, 2000, 'EARLY_PAYOUT_NOT_ALLOWED: early_payout_in_flight');
  IF (SELECT o.early_payout_problem FROM list_organization_payout_overview(v_org) o WHERE o.tournament_id = v_t)
     IS DISTINCT FROM 'early_payout_in_flight' THEN
    RAISE EXCEPTION 'E2 FAIL: overview does not say a request is in flight';
  END IF;
  BEGIN
    INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, request_seq, amount_cents, reason)
      VALUES (v_t, v_org, v_org, 'early', 2, 2000, 'hand-rolled');
    RAISE EXCEPTION 'E2 FAIL: a second live early payout was inserted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  RAISE NOTICE 'E2 PASS — a second live request is refused, and the index backs it';

  -- ===== E3: a rejected request does not consume a slot =====================
  UPDATE payouts SET approval = 'rejected', reviewed_by = v_owner, reviewed_at = now(), rejection_reason = 'typo' WHERE id = v_id;
  IF (SELECT o.early_requests_used FROM list_organization_payout_overview(v_org) o WHERE o.tournament_id = v_t) <> 0 THEN
    RAISE EXCEPTION 'E3 FAIL: a rejected request is counted as used';
  END IF;
  v_id2 := request_early_payout(v_t, v_owner, 4000, 'Venue deposit, corrected');
  IF (SELECT request_seq FROM payouts WHERE id = v_id2) <> 1 THEN
    RAISE EXCEPTION 'E3 FAIL: the request after a rejection took seq % (expected 1)', (SELECT request_seq FROM payouts WHERE id = v_id2);
  END IF;
  RAISE NOTICE 'E3 PASS — a rejected request leaves its slot free';

  -- ===== E4: the cap counts committed early money; a third request is refused
  UPDATE payouts SET approval = 'approved', reviewed_at = now() WHERE id = v_id2;
  PERFORM settle_payout(v_id2, 7001, true, 4000, NULL, NULL);

  -- Ceiling 9200, 4000 already paid early: 5200 left.
  PERFORM pg_temp.expect_early_refusal('E4', v_t, v_owner, 5201, 'EARLY_PAYOUT_EXCEEDS_CAP: 5201 cents requested, 5200 cents can be paid early');
  v_id := request_early_payout(v_t, v_owner, 3000, 'Arbiter fees');
  IF (SELECT request_seq FROM payouts WHERE id = v_id) <> 2 THEN
    RAISE EXCEPTION 'E4 FAIL: second request took seq % (expected 2)', (SELECT request_seq FROM payouts WHERE id = v_id);
  END IF;
  UPDATE payouts SET approval = 'approved', reviewed_at = now() WHERE id = v_id;
  PERFORM settle_payout(v_id, 7002, true, 3000, NULL, NULL);

  PERFORM pg_temp.expect_early_refusal('E4', v_t, v_owner, 1000, 'EARLY_PAYOUT_NOT_ALLOWED: early_payout_limit_reached');
  IF (SELECT o.early_requests_used FROM list_organization_payout_overview(v_org) o WHERE o.tournament_id = v_t) <> 2 THEN
    RAISE EXCEPTION 'E4 FAIL: overview does not show both slots used';
  END IF;
  -- The index is the last line of defence. Nothing is live, so only the seq index can fire.
  BEGIN
    INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, request_seq, amount_cents, reason, approval, reviewed_at)
      VALUES (v_t, v_org, v_org, 'early', 1, 1000, 'hand-rolled', 'approved', now());
    RAISE EXCEPTION 'E4 FAIL: a duplicate (tournament, request_seq) was inserted';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uniq_early_payout_seq_per_tournament%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'E4 PASS — cap counts paid early money; third request and duplicate seq refused';

  -- ===== E5: a failed request's retry reuses its seq ========================
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 5000, 'Venue deposit');
  UPDATE payouts SET approval = 'approved', reviewed_at = now() WHERE id = v_id;
  PERFORM settle_payout(v_id, 7003, false, NULL, NULL, 'send_instruction_rejected');

  v_id2 := request_early_payout(v_t, v_owner, 5000, 'Venue deposit, new account');
  IF (SELECT request_seq FROM payouts WHERE id = v_id2) <> 1 THEN
    RAISE EXCEPTION 'E5 FAIL: retry took seq % (expected the failed request''s 1)', (SELECT request_seq FROM payouts WHERE id = v_id2);
  END IF;
  IF (SELECT superseded_by FROM payouts WHERE id = v_id) IS DISTINCT FROM v_id2 THEN
    RAISE EXCEPTION 'E5 FAIL: failed request not linked to its retry';
  END IF;
  IF (SELECT o.early_requests_used FROM list_organization_payout_overview(v_org) o WHERE o.tournament_id = v_t) <> 1 THEN
    RAISE EXCEPTION 'E5 FAIL: the failed request and its retry count as two slots';
  END IF;
  -- The failed 5000 is not committed; only the retry is.
  IF (SELECT c.early_committed_cents FROM early_payout_cap(v_t) c) <> 5000 THEN
    RAISE EXCEPTION 'E5 FAIL: a failed request counted against the cap';
  END IF;
  RAISE NOTICE 'E5 PASS — a failed request''s retry reuses its seq, linked via superseded_by';

  -- ===== E6: every refusal =================================================
  v_t := pg_temp.closed_tournament(v_org, 2);

  PERFORM pg_temp.expect_early_refusal('E6 over cap', v_t, v_owner, 9201, 'EARLY_PAYOUT_EXCEEDS_CAP: 9201 cents requested, 9200 cents');
  PERFORM pg_temp.expect_early_refusal('E6 below min', v_t, v_owner, 999, 'PAYOUT_BELOW_MINIMUM: 999 cents requested');
  PERFORM pg_temp.expect_early_refusal('E6 no amount', v_t, v_owner, 0, 'EARLY_PAYOUT_INVALID');
  BEGIN
    PERFORM request_early_payout(v_t, v_owner, 2000, '   ');
    RAISE EXCEPTION 'E6 FAIL: a request with a blank reason was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'EARLY_PAYOUT_INVALID: a reason is required%' THEN RAISE; END IF;
  END;
  -- payout.request is owner-only; an org admin holds payout.view.
  BEGIN
    PERFORM request_early_payout(v_t, v_admin, 2000, 'Venue deposit');
    RAISE EXCEPTION 'E6 FAIL: an org admin requested an early payout';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Open registration is not a refusal (#663): an early payout can be asked
  -- for before entries close, whether the close is still ahead or unset.
  UPDATE tournaments SET registration_closed_at = now() + interval '1 day' WHERE id = v_t;
  IF early_payout_problem(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'E6 FAIL: open registration refused an early payout (%)', early_payout_problem(v_t);
  END IF;
  UPDATE tournaments SET registration_closed_at = now() - interval '1 minute' WHERE id = v_t;

  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  PERFORM pg_temp.expect_early_refusal('E6 cancellation', v_t, v_owner, 2000, 'EARLY_PAYOUT_NOT_ALLOWED: cancellation_pending');
  DELETE FROM tournament_cancellation_requests WHERE id = v_req;

  SELECT r.id INTO v_reg FROM registrations r WHERE r.tournament_id = v_t LIMIT 1;
  INSERT INTO refunds (registration_id, refund_amount_cents, reason)
    VALUES (v_reg, 10000, 'tournament_cancelled') RETURNING id INTO v_refund;
  PERFORM pg_temp.expect_early_refusal('E6 live refund', v_t, v_owner, 2000, 'EARLY_PAYOUT_NOT_ALLOWED: refund_pending');
  IF (SELECT c.live_refund_cents FROM early_payout_cap(v_t) c) <> 10000 THEN
    RAISE EXCEPTION 'E6 FAIL: live refund exposure not reported';
  END IF;
  DELETE FROM refunds WHERE id = v_refund;

  UPDATE organization_bank_accounts SET status = 'pending', verified_at = NULL WHERE organization_id = v_org;
  PERFORM pg_temp.expect_early_refusal('E6 unverified bank', v_t, v_owner, 2000, 'EARLY_PAYOUT_NOT_ALLOWED: bank_account_not_verified');
  UPDATE organization_bank_accounts SET status = 'verified', verified_at = now() WHERE organization_id = v_org;


  UPDATE organizations SET agreement_version = '2020-01-01' WHERE id = v_org;
  PERFORM pg_temp.expect_early_refusal('E6 stale agreement', v_t, v_owner, 2000, 'EARLY_PAYOUT_NOT_ALLOWED: agreement_not_current');
  UPDATE organizations SET agreement_version = current_organizer_agreement_version() WHERE id = v_org;

  -- Still requestable once every obstacle is cleared.
  PERFORM request_early_payout(v_t, v_owner, 2000, 'Venue deposit');

  -- A beneficiary, even one never accepted, makes payouts final-only.
  v_t := pg_temp.closed_tournament(v_org, 2, v_ben, v_owner);
  PERFORM pg_temp.expect_early_refusal('E6 beneficiary', v_t, v_owner, 2000, 'EARLY_PAYOUT_NOT_ALLOWED: beneficiary_set');

  -- One player: ceiling 4600. Less than RM10 of it left means nothing is payable early.
  v_t := pg_temp.closed_tournament(v_org, 1);
  v_id := request_early_payout(v_t, v_owner, 4500, 'Venue deposit');
  UPDATE payouts SET approval = 'approved', reviewed_at = now() WHERE id = v_id;
  PERFORM settle_payout(v_id, 7004, true, 4500, NULL, NULL);
  PERFORM pg_temp.expect_early_refusal('E6 nothing payable', v_t, v_owner, 1000, 'EARLY_PAYOUT_NOT_ALLOWED: nothing_payable_early');

  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  PERFORM pg_temp.expect_early_refusal('E6 cancelled', v_t, v_owner, 1000, 'EARLY_PAYOUT_NOT_ALLOWED: tournament_cancelled');
  RAISE NOTICE 'E6 PASS — every request_early_payout refusal holds';
END $$;

-- =============================================================================
-- EARLY PAYOUT REVIEW (#521): review_payout_request
-- =============================================================================
DO $$
DECLARE
  v_owner_role integer;
  v_org      uuid;
  v_owner    uuid;
  v_reviewer uuid;
  v_t        uuid;
  v_id       uuid;
  v_id2      uuid;
  v_auto     uuid;
  v_reg      uuid;
  v_refund   uuid;
  v_req      uuid;
  v_new_bank uuid;
  v_res      jsonb;
  v_po       payouts;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO users (email, first_name, last_name) VALUES ('rv-owner@test.local', 'O', 'R') RETURNING id INTO v_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('rv-admin@test.local', 'A', 'R') RETURNING id INTO v_reviewer;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('RV ORG', 'rv-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_org;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100000201', 'verified', 940001, now());
  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES (v_org, v_owner, v_owner_role);

  -- ===== V1: approve sets approval only; a second review is refused ==========
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  v_res := review_payout_request(v_id, v_reviewer, 'approve', NULL);
  SELECT * INTO v_po FROM payouts WHERE id = v_id;
  IF v_po.approval <> 'approved' OR v_po.status <> 'pending' OR v_po.reviewed_by <> v_reviewer
     OR v_po.reviewed_at IS NULL OR v_po.processed_at IS NOT NULL OR v_res->>'approval' <> 'approved' THEN
    RAISE EXCEPTION 'V1 FAIL: approve did not leave an approved, unsent payout: %', row_to_json(v_po);
  END IF;
  IF EXISTS (SELECT 1 FROM payments WHERE tournament_id = v_t AND type = 'organizer_payout') THEN
    RAISE EXCEPTION 'V1 FAIL: approving booked a ledger row';
  END IF;
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'reject', 'too late');
    RAISE EXCEPTION 'V1 FAIL: a reviewed payout was reviewed again';
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE <> 'P0001' OR SQLERRM NOT LIKE 'PAYOUT_ALREADY_REVIEWED%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'V1 PASS — approve moves no money; reviewing twice is P0001';

  -- ===== V2: reject frees the reservation and records why ===================
  PERFORM settle_payout(v_id, 8001, true, 4000, NULL, NULL);
  v_id := request_early_payout(v_t, v_owner, 3000, 'Arbiter fees');
  IF available_payout_cents(v_t) <> 11400 THEN
    RAISE EXCEPTION 'V2 FAIL: precondition, available=%', available_payout_cents(v_t);
  END IF;
  PERFORM review_payout_request(v_id, v_reviewer, 'reject', '  Send the invoice first  ');
  SELECT * INTO v_po FROM payouts WHERE id = v_id;
  IF v_po.approval <> 'rejected' OR v_po.rejection_reason <> 'Send the invoice first' OR v_po.reviewed_by <> v_reviewer THEN
    RAISE EXCEPTION 'V2 FAIL: rejection not recorded: %', row_to_json(v_po);
  END IF;
  IF available_payout_cents(v_t) <> 14400 THEN
    RAISE EXCEPTION 'V2 FAIL: a rejected request still reserves money: available=%', available_payout_cents(v_t);
  END IF;
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V2 FAIL: a rejected payout was approved';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_ALREADY_REVIEWED%' THEN RAISE; END IF;
  END;
  -- The rejection cost nothing: the second slot is still free.
  v_id := request_early_payout(v_t, v_owner, 3000, 'Arbiter fees, with invoice');
  IF (SELECT request_seq FROM payouts WHERE id = v_id) <> 2 THEN
    RAISE EXCEPTION 'V2 FAIL: request after a rejection did not take seq 2';
  END IF;
  RAISE NOTICE 'V2 PASS — reject frees the reservation and the slot';

  -- ===== V3: approve re-runs the guards =====================================
  -- A cancellation filed while the request waited.
  v_t := pg_temp.closed_tournament(v_org, 3);
  v_id := request_early_payout(v_t, v_owner, 13800, 'Venue deposit');
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V3 FAIL: approved during a pending cancellation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'EARLY_PAYOUT_NOT_ALLOWED: cancellation_pending%' THEN RAISE; END IF;
  END;
  IF (SELECT approval FROM payouts WHERE id = v_id) <> 'pending' THEN
    RAISE EXCEPTION 'V3 FAIL: a refused approval changed the request';
  END IF;
  DELETE FROM tournament_cancellation_requests WHERE id = v_req;

  -- A refund that landed while it waited: net 27600 -> 18400, so the ceiling is 9200.
  SELECT r.id INTO v_reg FROM registrations r WHERE r.tournament_id = v_t LIMIT 1;
  INSERT INTO refunds (registration_id, refund_amount_cents, reason)
    VALUES (v_reg, 10000, 'tournament_cancelled') RETURNING id INTO v_refund;
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V3 FAIL: approved with a refund outstanding';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'EARLY_PAYOUT_NOT_ALLOWED: refund_pending%' THEN RAISE; END IF;
  END;
  PERFORM settle_refund(v_refund, 'chip-refund-rv', true, NULL);
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V3 FAIL: approved above the collapsed cap';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'EARLY_PAYOUT_EXCEEDS_CAP: 13800 cents requested, 9200 cents can be paid early%' THEN RAISE; END IF;
  END;

  -- The organizer fell behind on the agreement.
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id2 := request_early_payout(v_t, v_owner, 2000, 'Venue deposit');
  UPDATE organizations SET agreement_version = '2020-01-01' WHERE id = v_org;
  BEGIN
    PERFORM review_payout_request(v_id2, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V3 FAIL: approved on a stale agreement';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'EARLY_PAYOUT_NOT_ALLOWED: agreement_not_current%' THEN RAISE; END IF;
  END;
  UPDATE organizations SET agreement_version = current_organizer_agreement_version() WHERE id = v_org;
  RAISE NOTICE 'V3 PASS — approve re-runs cancellation, refund, cap and recipient checks';

  -- ===== V4: approve re-snapshots the bank account ==========================
  -- v_id2 still waits. The organizer replaces their account in the meantime.
  UPDATE organization_bank_accounts SET is_active = false WHERE organization_id = v_org AND is_active;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'CIMB', 'CIBBMYKL', 'Org', '800100000202', 'verified', 940002, now()) RETURNING id INTO v_new_bank;
  PERFORM review_payout_request(v_id2, v_reviewer, 'approve', NULL);
  IF (SELECT bank_account_id FROM payouts WHERE id = v_id2) IS DISTINCT FROM v_new_bank THEN
    RAISE EXCEPTION 'V4 FAIL: approval kept the replaced bank account';
  END IF;
  RAISE NOTICE 'V4 PASS — approval sends to the current verified account';

  -- ===== V5: missing, automatic and malformed reviews =======================
  BEGIN
    PERFORM review_payout_request(gen_random_uuid(), v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V5 FAIL: reviewed a payout that does not exist';
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
  v_t := pg_temp.closed_tournament(v_org, 1);
  v_auto := queue_payout(v_t, 'automatic', NULL, v_reviewer);
  BEGIN
    PERFORM review_payout_request(v_auto, v_reviewer, 'reject', 'no');
    RAISE EXCEPTION 'V5 FAIL: an automatic payout was reviewed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PAYOUT_ALREADY_REVIEWED%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'reject', '  ');
    RAISE EXCEPTION 'V5 FAIL: rejected without a reason';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  BEGIN
    PERFORM review_payout_request(v_id, v_reviewer, 'delete', NULL);
    RAISE EXCEPTION 'V5 FAIL: accepted an unknown action';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  RAISE NOTICE 'V5 PASS — missing is P0002; automatic and malformed reviews refused';

  -- ===== V6: rejecting a retry unlinks the failed request it superseded =====
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 5000, 'Venue deposit');
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  PERFORM settle_payout(v_id, 8002, false, NULL, NULL, 'send_instruction_rejected');
  v_id2 := request_early_payout(v_t, v_owner, 5000, 'Venue deposit again');
  PERFORM review_payout_request(v_id2, v_reviewer, 'reject', 'Wrong amount');
  IF (SELECT superseded_by FROM payouts WHERE id = v_id) IS NOT NULL THEN
    RAISE EXCEPTION 'V6 FAIL: the failed request still points at a rejected retry';
  END IF;
  v_id2 := request_early_payout(v_t, v_owner, 4000, 'Venue deposit, corrected');
  IF (SELECT superseded_by FROM payouts WHERE id = v_id) IS DISTINCT FROM v_id2
     OR (SELECT request_seq FROM payouts WHERE id = v_id2) <> 1 THEN
    RAISE EXCEPTION 'V6 FAIL: the next request did not take over the failed slot';
  END IF;
  RAISE NOTICE 'V6 PASS — a rejected retry hands the failed slot back';
END $$;

-- =============================================================================
-- CANCELLATION GUARD (#521): review_tournament_cancellation refuses once an
-- organizer payout has been paid or is being sent.
-- =============================================================================
DO $$
DECLARE
  v_owner_role integer;
  v_org      uuid;
  v_owner    uuid;
  v_reviewer uuid;
  v_t        uuid;
  v_id       uuid;
  v_req      uuid;
  v_claim    text;
  v_admin_role integer;
  v_net      bigint;
  v_pay      uuid;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO users (email, first_name, last_name) VALUES ('cg-owner@test.local', 'O', 'C') RETURNING id INTO v_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('cg-admin@test.local', 'A', 'C') RETURNING id INTO v_reviewer;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('CG ORG', 'cg-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_org;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100000301', 'verified', 950001, now());
  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES (v_org, v_owner, v_owner_role);

  -- ===== C1: a paid early payout blocks approval, with the shortfall ========
  -- Two players paid 20000 gross; 4000 left early. Refunding both needs 20000,
  -- 16000 is held, so the refunds are 4000 short.
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  PERFORM settle_payout(v_id, 9001, true, 4000, NULL, NULL);

  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  BEGIN
    PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'C1 FAIL: cancellation approved after a paid payout';
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE <> 'P0001'
       OR SQLERRM NOT LIKE 'CANCELLATION_BLOCKED_BY_PAYOUT: 4000 cents paid out, 4000 cents short of the refunds%' THEN
      RAISE;
    END IF;
  END;
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'published'
     OR (SELECT status FROM tournament_cancellation_requests WHERE id = v_req) <> 'pending'
     OR EXISTS (SELECT 1 FROM refunds rf JOIN registrations r ON r.id = rf.registration_id WHERE r.tournament_id = v_t) THEN
    RAISE EXCEPTION 'C1 FAIL: a refused approval changed something';
  END IF;
  -- Rejecting is still possible.
  PERFORM review_tournament_cancellation(v_req, v_reviewer, 'reject', 'Recover the payout first');
  RAISE NOTICE 'C1 PASS — a paid payout blocks cancellation approval, reporting the shortfall';

  -- ===== C2: a payout being sent blocks it too =============================
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  UPDATE payouts SET status = 'processing', chip_send_instruction_id = 9002 WHERE id = v_id;
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  BEGIN
    PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'C2 FAIL: cancellation approved with a payout in flight';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C2 PASS — a payout being sent blocks cancellation approval';

  -- ===== C3: a payout not yet sent doesn't ==================================
  -- executePayout fails it on the cancelled tournament instead.
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'cancelled' THEN
    RAISE EXCEPTION 'C3 FAIL: an unsent payout blocked cancellation';
  END IF;
  RAISE NOTICE 'C3 PASS — an approved but unsent payout does not block cancellation';

  -- ===== C4: claiming a send is what blocks the cancellation ===============
  -- executePayout's block check and its call to CHIP are far apart; the claim
  -- closes that gap by re-checking and marking the row 'processing' together.
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  IF claim_payout_send(v_id) IS DISTINCT FROM 'not_claimable' THEN
    RAISE EXCEPTION 'C4 FAIL: claimed a request nobody approved';
  END IF;
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  -- In its own statement: a subquery in the same expression reads the snapshot
  -- from before the claim's UPDATE.
  v_claim := claim_payout_send(v_id);
  IF v_claim IS NOT NULL
     OR (SELECT status FROM payouts WHERE id = v_id) <> 'processing'
     OR (SELECT chip_send_instruction_id FROM payouts WHERE id = v_id) IS NOT NULL THEN
    RAISE EXCEPTION 'C4 FAIL: an approved payout was not claimed';
  END IF;
  IF claim_payout_send(v_id) IS DISTINCT FROM 'not_claimable' THEN
    RAISE EXCEPTION 'C4 FAIL: a payout was claimed twice';
  END IF;
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  BEGIN
    PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'C4 FAIL: cancellation approved while a send was claimed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C4 PASS — a claimed send blocks cancellation, and is claimed once';

  -- ===== C5: a claim re-checks the blocks ===================================
  -- The cancellation was approved after executePayout's own check: the claim
  -- refuses, and nothing is marked as being sent.
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  IF claim_payout_send(v_id) IS DISTINCT FROM 'cancellation_pending' THEN
    RAISE EXCEPTION 'C5 FAIL: claimed with a cancellation request open';
  END IF;
  PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
  v_claim := claim_payout_send(v_id);
  IF v_claim IS DISTINCT FROM 'tournament_cancelled'
     OR (SELECT status FROM payouts WHERE id = v_id) <> 'pending' THEN
    RAISE EXCEPTION 'C5 FAIL: claimed the payout of a cancelled tournament';
  END IF;
  RAISE NOTICE 'C5 PASS — a claim refuses a cancelled or cancelling tournament';

  -- ===== C6: an adjustment counts as money the organizer paid back (#991) ===
  -- 4000 left early, as in C1. The organizer repays 1500, then the other 2500.
  SELECT id INTO v_admin_role FROM roles WHERE name = 'platform_admin';
  INSERT INTO user_global_roles (user_id, role_id) VALUES (v_reviewer, v_admin_role);
  v_t := pg_temp.closed_tournament(v_org, 2);
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  PERFORM review_payout_request(v_id, v_reviewer, 'approve', NULL);
  PERFORM settle_payout(v_id, 9006, true, 4000, NULL, NULL);
  SELECT net_payout_cents INTO v_net FROM tournament_payout_summary WHERE tournament_id = v_t;

  BEGIN
    PERFORM record_payout_adjustment(v_t, 1500, 'TRX-1', v_owner);
    RAISE EXCEPTION 'C6 FAIL: an organizer recorded their own adjustment';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM record_payout_adjustment(v_t, 0, 'TRX-1', v_reviewer);
    RAISE EXCEPTION 'C6 FAIL: a zero adjustment was recorded';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM record_payout_adjustment(v_t, 1500, '  ', v_reviewer);
    RAISE EXCEPTION 'C6 FAIL: an adjustment without a reference was recorded';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    INSERT INTO payments (type, tournament_id, organization_id, gross_amount_cents, net_amount_cents, status, paid_at, manual_reference)
      VALUES ('adjustment', v_t, v_org, -100, -100, 'paid', now(), 'TRX-X');
    RAISE EXCEPTION 'C6 FAIL: a negative adjustment row was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  v_pay := (record_payout_adjustment(v_t, 1500, ' TRX-1 ', v_reviewer) ->> 'payment_id')::uuid;
  IF (SELECT net_payout_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> v_net + 1500
     OR (SELECT total_adjustment_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 1500 THEN
    RAISE EXCEPTION 'C6 FAIL: the adjustment did not raise net_payout_cents by 1500';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM payments
    WHERE id = v_pay AND type = 'adjustment' AND organization_id = v_org AND registration_id IS NULL
      AND gross_amount_cents = 1500 AND platform_fee_cents = 0 AND net_amount_cents = 1500
      AND status = 'paid' AND manual_reference = 'TRX-1'
  ) THEN
    RAISE EXCEPTION 'C6 FAIL: the adjustment row has the wrong shape';
  END IF;
  IF (SELECT changed_by FROM audit_logs WHERE table_name = 'payments' AND record_id = v_pay::text AND action = 'INSERT')
     IS DISTINCT FROM v_reviewer THEN
    RAISE EXCEPTION 'C6 FAIL: the audit log does not name the admin';
  END IF;

  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through') RETURNING id INTO v_req;
  BEGIN
    PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'C6 FAIL: cancellation approved while the refunds are still short';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'CANCELLATION_BLOCKED_BY_PAYOUT: 4000 cents paid out, 2500 cents short of the refunds%' THEN
      RAISE;
    END IF;
  END;

  PERFORM record_payout_adjustment(v_t, 2500, 'TRX-2', v_reviewer);
  PERFORM review_tournament_cancellation(v_req, v_reviewer, 'approve', NULL);
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'cancelled'
     OR (SELECT count(*) FROM refunds rf JOIN registrations r ON r.id = rf.registration_id WHERE r.tournament_id = v_t) <> 2 THEN
    RAISE EXCEPTION 'C6 FAIL: the repaid shortfall did not unblock the cancellation';
  END IF;
  RAISE NOTICE 'C6 PASS — an adjustment raises net_payout_cents and unblocks a cancellation once repaid';
END $$;

-- =============================================================================
-- The automatic payout sweep (#522): tournament_end_instant and
-- list_payable_tournaments.
-- =============================================================================

-- A published tournament that ended on p_end at a venue in p_tz, with one paid
-- registration (net 9200). Played in the past, so it is built directly: the
-- registration functions refuse a closed tournament, and guard_paid_fields
-- refuses moving the dates once someone has paid.
CREATE FUNCTION pg_temp.ended_tournament(p_org uuid, p_end date, p_tz text DEFAULT 'Asia/Kuala_Lumpur')
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t      uuid;
  v_player uuid;
  v_reg    uuid;
  v_pay    uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address, timezone,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'SWEEP T', 'Venue', 'Selangor', 'Address', p_tz,
    p_end - 1, p_end, (p_end - 2)::timestamptz,
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((p_end - 2)::timestamptz) - interval '1 day'), ((p_end - 2)::timestamptz)
  ) RETURNING id INTO v_t;

  INSERT INTO users (email, first_name, last_name)
    VALUES ('sweep-' || gen_random_uuid() || '@test.local', 'S', 'W') RETURNING id INTO v_player;
  INSERT INTO registrations (user_id, tournament_id, fee_tier, status, confirmed_at)
    VALUES (v_player, v_t, 'standard', 'confirmed', now()) RETURNING id INTO v_reg;
  INSERT INTO payments (
    type, tournament_id, registration_id, user_id, organization_id,
    gross_amount_cents, platform_fee_cents, net_amount_cents,
    status, paid_at, checkout_attempt_id, fee_tier
  ) VALUES (
    'registration', v_t, v_reg, v_player, p_org, 10000, 800, 9200,
    'paid', now(), pg_temp.new_attempt(v_t, v_player, 10000), 'standard'
  ) RETURNING id INTO v_pay;
  UPDATE registrations SET current_payment_id = v_pay WHERE id = v_reg;
  RETURN v_t;
END $$;

-- Whether list_payable_tournaments lists p_t at p_as_of.
CREATE FUNCTION pg_temp.payable(p_t uuid, p_as_of timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM list_payable_tournaments(3, 1000, p_as_of) l WHERE l.tournament_id = p_t
  );
$$;

DO $$
DECLARE
  v_owner_role integer;
  v_org      uuid;
  v_lapsed   uuid;
  v_owner    uuid;
  v_reviewer uuid;
  v_kl       uuid;
  v_tokyo    uuid;
  v_kl_end   timestamptz;
  v_tok_end  timestamptz;
  v_t        uuid;
  v_id       uuid;
  v_reg      uuid;
  v_row      record;
  v_ended    date := current_date - 10;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO users (email, first_name, last_name) VALUES ('sw-owner@test.local', 'O', 'S') RETURNING id INTO v_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('sw-admin@test.local', 'A', 'S') RETURNING id INTO v_reviewer;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('SW ORG', 'sw-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_org;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('SW LAPSED', 'sw-lapsed@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id INTO v_lapsed;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100000401', 'verified', 960001, now());
  -- Registered with CHIP, not yet verified.
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id)
    VALUES (v_lapsed, 'Maybank', 'MBBEMYKL', 'Lapsed', '514100000402', 'pending', 960002);
  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES (v_org, v_owner, v_owner_role);

  -- ===== S1: the end instant is local midnight in the venue's own zone =======
  v_kl    := pg_temp.ended_tournament(v_org, DATE '2026-03-10', 'Asia/Kuala_Lumpur');
  v_tokyo := pg_temp.ended_tournament(v_org, DATE '2026-03-10', 'Asia/Tokyo');
  v_kl_end  := tournament_end_instant(v_kl);
  v_tok_end := tournament_end_instant(v_tokyo);
  IF v_kl_end <> TIMESTAMPTZ '2026-03-10 16:00:00+00' THEN
    RAISE EXCEPTION 'S1 FAIL: KL end instant=% (expected midnight 11 Mar at GMT+8)', v_kl_end;
  END IF;
  IF v_tok_end <> TIMESTAMPTZ '2026-03-10 15:00:00+00' THEN
    RAISE EXCEPTION 'S1 FAIL: Tokyo end instant=% (expected midnight 11 Mar at GMT+9)', v_tok_end;
  END IF;
  IF v_kl_end - v_tok_end <> interval '1 hour' THEN
    RAISE EXCEPTION 'S1 FAIL: the instants are % apart (expected exactly 1 hour)', v_kl_end - v_tok_end;
  END IF;
  -- Half an hour after Tokyo's deadline, KL's is still half an hour away.
  IF NOT pg_temp.payable(v_tokyo, v_tok_end + interval '3 days 30 minutes') THEN
    RAISE EXCEPTION 'S1 FAIL: the Tokyo tournament is not payable after its deadline';
  END IF;
  IF pg_temp.payable(v_kl, v_tok_end + interval '3 days 30 minutes') THEN
    RAISE EXCEPTION 'S1 FAIL: the KL tournament is payable before its deadline';
  END IF;
  IF tournament_end_instant(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'S1 FAIL: an unknown tournament has an end instant';
  END IF;
  RAISE NOTICE 'S1 PASS — the end instant follows the venue timezone; GMT+9 is payable an hour before GMT+8';

  -- ===== S2: the hold is measured from the end instant ======================
  IF pg_temp.payable(v_kl, v_kl_end + interval '2 days 23 hours') THEN
    RAISE EXCEPTION 'S2 FAIL: payable at end + 2d 23h';
  END IF;
  IF NOT pg_temp.payable(v_kl, v_kl_end + interval '3 days 1 minute') THEN
    RAISE EXCEPTION 'S2 FAIL: not payable at end + 3d 1m';
  END IF;
  SELECT * INTO v_row FROM list_payable_tournaments(3, 1000, v_kl_end + interval '3 days 1 minute') l
    WHERE l.tournament_id = v_kl;
  IF v_row.recipient_organization_id <> v_org OR v_row.available_cents <> 9200
     OR v_row.end_instant <> v_kl_end THEN
    RAISE EXCEPTION 'S2 FAIL: listed row is wrong: %', row_to_json(v_row);
  END IF;
  -- Below the minimum, nothing is listed.
  IF EXISTS (SELECT 1 FROM list_payable_tournaments(3, 9201, v_kl_end + interval '3 days 1 minute') l
             WHERE l.tournament_id = v_kl) THEN
    RAISE EXCEPTION 'S2 FAIL: listed with less than p_min_cents available';
  END IF;
  RAISE NOTICE 'S2 PASS — not payable at end + 2d 23h, payable at end + 3d 1m';

  -- ===== S3: what keeps an ended tournament off the list ====================
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  IF NOT pg_temp.payable(v_t) THEN
    RAISE EXCEPTION 'S3 FAIL: control tournament is not payable';
  END IF;

  -- Cancelled.
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: a cancelled tournament is payable'; END IF;

  -- A cancellation under review.
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue fell through');
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: payable with a cancellation pending'; END IF;

  -- A player refund not yet settled.
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  SELECT id INTO v_reg FROM registrations WHERE tournament_id = v_t;
  INSERT INTO refunds (registration_id, refund_amount_cents, reason) VALUES (v_reg, 10000, 'tournament_cancelled');
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: payable with a refund unsettled'; END IF;

  -- A recipient whose bank account isn't verified.
  v_t := pg_temp.ended_tournament(v_lapsed, v_ended);
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: payable to an unverified bank account'; END IF;

  -- An automatic payout in progress. Once it is paid, the 4200 left is payable
  -- as a top-up (#915, supabase/tests/automatic_payout_top_ups.sql).
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  v_id := queue_payout(v_t, 'automatic', 5000, NULL);
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: payable with an automatic payout queued'; END IF;
  PERFORM settle_payout(v_id, 9101, true, 5000, NULL, NULL);
  IF NOT pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: the rest is not payable after a paid automatic payout'; END IF;

  -- An early payout in flight.
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  UPDATE tournaments SET registration_closed_at = registration_deadline WHERE id = v_t;
  v_id := request_early_payout(v_t, v_owner, 4000, 'Venue deposit');
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: payable with an early request awaiting review'; END IF;
  -- Rejected, it reserves nothing and no longer holds the sweep up.
  PERFORM review_payout_request(v_id, v_reviewer, 'reject', 'Not needed');
  IF NOT pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: a rejected early request blocks the sweep'; END IF;

  -- A failed automatic payout is retried.
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  v_id := queue_payout(v_t, 'automatic', NULL, NULL);
  PERFORM settle_payout(v_id, NULL, false, NULL, NULL, 'chip_send_422: bad account');
  IF NOT pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: a failed automatic payout is not retried'; END IF;

  -- A draft never is, ended or not. Nothing moves a tournament back to draft,
  -- and its commission is fixed (#988), so the trigger is set aside for this.
  v_t := pg_temp.ended_tournament(v_org, v_ended);
  ALTER TABLE tournaments DISABLE TRIGGER fix_commission_rate;
  UPDATE tournaments
    SET status = 'draft', slug = NULL, published_at = NULL, registration_closed_at = NULL,
        commission_rate = NULL
    WHERE id = v_t;
  ALTER TABLE tournaments ENABLE TRIGGER fix_commission_rate;
  IF pg_temp.payable(v_t) THEN RAISE EXCEPTION 'S3 FAIL: a draft tournament is payable'; END IF;
  RAISE NOTICE 'S3 PASS — cancelled, cancelling, refunding, unpayable recipient, live payout and draft are all excluded';

  -- ===== S4: running the sweep twice queues nothing new =====================
  -- What the cron route does: queue every listed tournament, then list again.
  FOR v_row IN SELECT * FROM list_payable_tournaments(3, 1000) LOOP
    PERFORM queue_payout(v_row.tournament_id, 'automatic', NULL, NULL);
  END LOOP;
  IF EXISTS (SELECT 1 FROM list_payable_tournaments(3, 1000)) THEN
    RAISE EXCEPTION 'S4 FAIL: tournaments still listed after the sweep queued them';
  END IF;
  -- And queueing a swept tournament again is a no-op, not an error.
  SELECT tournament_id INTO v_t FROM payouts
    WHERE kind = 'automatic' AND status = 'pending' AND organization_id = v_org
    ORDER BY created_at DESC LIMIT 1;
  IF queue_payout(v_t, 'automatic', NULL, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'S4 FAIL: a second queue_payout created another automatic payout';
  END IF;
  RAISE NOTICE 'S4 PASS — a second sweep finds nothing to queue';
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL SCENARIOS PASSED'; END $$;

ROLLBACK;
