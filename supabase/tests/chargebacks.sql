-- =============================================================================
-- Chargebacks (#916, 0191_ledger_functions.sql):
--   C1  a chargeback on a one-line purchase books the line, lowers the payout
--       figures by its net, and blocks payouts and early payouts
--   C2  a redelivered event is a no-op
--   C3  a reversal restores the figures and lifts the block with a
--       chargeback_reversal entry that cancels the chargeback's on the ledger
--       (#1119); a redelivery, or a reversal under a new CHIP id, is a no-op
--   C4  after a payout, the chargeback is a repayable shortfall; closing it as
--       lost lifts the block, and later revenue nets against the shortfall
--   C5  on a cart: the amount of one line books that line, the whole cart books
--       every line, anything else is recorded open and books nothing
--   C7  an unknown purchase is reported, not recorded
--   C8  close_chargeback refuses a chargeback that isn't open, or isn't there
--   C9  list_chargebacks names the players, payer and shortfall
--
-- C6 (prize funding chargebacks) went with platform prize funding in the
-- revised schema.
--
--   C11 a charged-back player isn't eligible to play, open or lost, until the
--       dispute is won, and can't be recorded as a winner; the registration
--       stays confirmed and keeps its seat while the dispute is open; losing
--       it frees the seat, and winning it later takes the seat back
--   C10 close_chargeback needs platform.chargeback.close and marks the
--       chargeback lost, resolved now by that admin; RLS lets org staff with
--       chargeback.read and platform admins read a tournament's chargebacks,
--       nobody else, and no client writes one (#1113)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.ended_tournament(p_org uuid) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, timezone,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'CB T ' || gen_random_uuid(), 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    current_date - 11, current_date - 10, (current_date - 12)::timestamptz,
    'classical', 5, 'swiss', 90, 0, 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 12)::timestamptz) - interval '1 day'), ((current_date - 12)::timestamptz)
  ) RETURNING id;
$$;

-- Moves the tournament's two days so it ends on p_end: an early payout can
-- only be requested before the end.
CREATE FUNCTION pg_temp.move_end(p_t uuid, p_end date) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.reschedule_tournament_id', p_t::text, true);
  UPDATE tournaments SET start_date = p_end - 1, end_date = p_end WHERE id = p_t;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
END $$;

-- A paid checkout attempt of p_lines registrations at RM100 each (net 9300
-- at 7%), under CHIP purchase p_purchase, settled through
-- settle_checkout_attempt so the ledger books it. Returns the attempt id.
CREATE FUNCTION pg_temp.paid_cart(p_t uuid, p_org uuid, p_purchase text, p_lines integer)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_payer   uuid;
  v_player  uuid;
  v_reg     uuid;
  v_pay     bigint;
  v_attempt uuid;
BEGIN
  v_payer := test.account('cb-payer-' || p_purchase || '@test.local', 'Payer', p_purchase);
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (p_t, 1, 'standard', 10000) ON CONFLICT DO NOTHING;
  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at, gateway_transaction_id)
    VALUES (p_t, v_payer, 10000 * p_lines, now() + interval '10 minutes', p_purchase) RETURNING id INTO v_attempt;
  FOR i IN 1..p_lines LOOP
    v_player := test.account('cb-' || p_purchase || '-' || i || '@test.local', 'Player', p_purchase || '-' || i);
    INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status)
      VALUES (test.pid(v_player), p_t, 1, 'pending_payment')
    RETURNING id INTO v_reg;
    INSERT INTO payments (checkout_attempt_id, registration_id, tournament_id, entry_fee_id,
                          gross_amount_cents, platform_fee_cents, net_amount_cents)
      VALUES (v_attempt, v_reg, p_t, 1, 10000, 700, 9300)
    RETURNING id INTO v_pay;
    UPDATE registrations SET current_payment_id = v_pay WHERE id = v_reg;
  END LOOP;
  PERFORM settle_checkout_attempt(v_attempt, true, 10000 * p_lines, 'visa');
  RETURN v_attempt;
END $$;

CREATE FUNCTION pg_temp.net_payout(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  SELECT COALESCE(SUM(net_payout_cents), 0)::integer FROM tournament_payout_summary WHERE tournament_id = p_t;
$$;

CREATE FUNCTION pg_temp.listed(p_t uuid) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM list_payable_tournaments(3, 1000) WHERE tournament_id = p_t);
$$;

DO $$
DECLARE
  v_org     uuid;
  v_admin   uuid;
  v_t       uuid;
  v_attempt uuid;
  v_res     jsonb;
  v_cb      integer;
  v_payout  uuid;
  v_row     record;
  v_count   integer;
BEGIN
  v_admin := test.account('cb-admin@test.local', 'A', 'C');
  v_org := test.organization('CB ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  UPDATE organizations SET email = 'cb-org@test.local' WHERE id = v_org;
  INSERT INTO organizer_agreement_acceptances (organization_id, version) VALUES (v_org, current_organizer_agreement_version());
  PERFORM test.grant(v_admin, 'platform_admin');
  PERFORM test.grant(v_admin, 'owner', v_org);
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, gateway_bank_account_id, checked_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100009161', 'verified', 991601, now());

  -- ===== C1: a one-line purchase ============================================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p1', 1);
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p1b', 1);
  IF pg_temp.net_payout(v_t) <> 18600 OR NOT pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C1 FAIL: fixture';
  END IF;
  v_res := record_chargeback('cb_c1', 'cb_p1', 10000, 'visa');
  IF NOT (v_res->>'recorded')::boolean OR (v_res->>'booked_cents')::int <> 10000
     OR (v_res->>'organizer_loss_cents')::int <> 9300
     OR jsonb_array_length(v_res->'registration_ids') <> 1 THEN
    RAISE EXCEPTION 'C1 FAIL: recorded %', v_res;
  END IF;
  v_cb := (v_res->>'chargeback_id')::integer;
  IF pg_temp.net_payout(v_t) <> 9300 THEN
    RAISE EXCEPTION 'C1 FAIL: net payout is %, expected 9300', pg_temp.net_payout(v_t);
  END IF;
  IF (SELECT effective_platform_fee_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 700
     OR (SELECT total_charged_back_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 10000 THEN
    RAISE EXCEPTION 'C1 FAIL: fee and charged-back totals';
  END IF;
  IF tournament_payout_block_reason(v_t) IS DISTINCT FROM 'chargeback_open' OR pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C1 FAIL: an open chargeback blocks payouts';
  END IF;
  PERFORM pg_temp.move_end(v_t, current_date + 10);
  IF early_payout_problem(v_t) IS DISTINCT FROM 'chargeback_open' THEN
    RAISE EXCEPTION 'C1 FAIL: and early payouts, got %', early_payout_problem(v_t);
  END IF;
  PERFORM pg_temp.move_end(v_t, current_date - 10);
  IF (SELECT r.status FROM ledger l JOIN payments p ON p.id = l.payment_id
        JOIN registrations r ON r.id = p.registration_id
      WHERE l.chargeback_id = v_cb AND l.type = 'chargeback') <> 'confirmed' THEN
    RAISE EXCEPTION 'C1 FAIL: the registration stays confirmed';
  END IF;

  -- ===== C2: a redelivery ===================================================
  v_res := record_chargeback('cb_c1', 'cb_p1', 10000, 'visa');
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'already_recorded'
     OR (v_res->>'chargeback_id')::integer <> v_cb THEN
    RAISE EXCEPTION 'C2 FAIL: %', v_res;
  END IF;
  IF (SELECT count(*) FROM ledger WHERE type = 'chargeback' AND tournament_id = v_t) <> 1 THEN
    RAISE EXCEPTION 'C2 FAIL: booked twice';
  END IF;

  -- ===== C3: a reversal =====================================================
  v_res := record_chargeback_reversal('cb_c1', 'cb_p1');
  IF NOT (v_res->>'recorded')::boolean OR (v_res->>'restored_cents')::int <> 10000 THEN
    RAISE EXCEPTION 'C3 FAIL: %', v_res;
  END IF;
  IF pg_temp.net_payout(v_t) <> 18600 OR tournament_payout_block_reason(v_t) IS NOT NULL OR NOT pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C3 FAIL: the reversal restores and unblocks';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger WHERE chargeback_id = v_cb AND type = 'chargeback_reversal')
     OR (SELECT sum(amount_cents) FROM ledger WHERE chargeback_id = v_cb) <> 0 THEN
    RAISE EXCEPTION 'C3 FAIL: the reversal entry does not cancel the chargeback''s';
  END IF;
  IF (record_chargeback_reversal('cb_c1', 'cb_p1')->>'reason') <> 'already_recorded' THEN
    RAISE EXCEPTION 'C3 FAIL: a redelivered reversal is a no-op';
  END IF;
  v_res := record_chargeback('cb_c3', 'cb_p1b', 10000, 'visa');
  IF (record_chargeback_reversal('cb_c3_rev', 'cb_p1b')->>'recorded')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'C3 FAIL: a reversal under its own id matches the purchase';
  END IF;
  IF (record_chargeback_reversal('cb_c3_rev', 'cb_p1b')->>'reason') <> 'already_recorded' THEN
    RAISE EXCEPTION 'C3 FAIL: and its redelivery is a no-op';
  END IF;
  IF (record_chargeback_reversal('cb_nothing', 'cb_p1b')->>'reason') <> 'unknown_chargeback' THEN
    RAISE EXCEPTION 'C3 FAIL: nothing left to reverse';
  END IF;

  -- ===== C4: after a payout =================================================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p4', 1);
  v_payout := queue_payout(v_t, NULL, NULL);
  PERFORM settle_payout(v_payout, 916004, true, 9300, NULL, NULL);
  v_res := record_chargeback('cb_c4', 'cb_p4', 10000, 'grabpay');
  IF (v_res->>'shortfall_cents')::int <> 9300 OR pg_temp.net_payout(v_t) <> -9300 OR available_payout_cents(v_t) <> 0 THEN
    RAISE EXCEPTION 'C4 FAIL: a repayable shortfall, got %', v_res;
  END IF;
  IF close_chargeback((v_res->>'chargeback_id')::integer, v_admin) IS NOT NULL THEN
    RAISE EXCEPTION 'C4 FAIL: close as lost';
  END IF;
  IF (SELECT status FROM chargebacks WHERE id = (v_res->>'chargeback_id')::integer) <> 'lost'
     OR tournament_payout_block_reason(v_t) IS NOT NULL OR pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C4 FAIL: lost lifts the block, nothing is payable';
  END IF;
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p4b', 1);
  IF available_payout_cents(v_t) <> 0 OR pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C4 FAIL: later revenue nets against the shortfall';
  END IF;

  -- ===== C5: a cart =========================================================
  v_t := pg_temp.ended_tournament(v_org);
  v_attempt := pg_temp.paid_cart(v_t, v_org, 'cb_p5', 3);
  v_res := record_chargeback('cb_c5a', 'cb_p5', 10000, NULL);
  IF (v_res->>'booked_cents')::int <> 10000 THEN
    RAISE EXCEPTION 'C5 FAIL: one line, got %', v_res;
  END IF;
  IF (v_res->'registration_ids'->>0)::uuid <> (
       SELECT registration_id FROM payments WHERE checkout_attempt_id = v_attempt ORDER BY id LIMIT 1) THEN
    RAISE EXCEPTION 'C5 FAIL: the earliest line';
  END IF;
  IF (SELECT payment_method FROM chargebacks WHERE id = (v_res->>'chargeback_id')::integer) <> 'visa' THEN
    RAISE EXCEPTION 'C5 FAIL: the method falls back to the attempt''s';
  END IF;
  v_res := record_chargeback('cb_c5b', 'cb_p5', 20000, NULL);
  IF (v_res->>'booked_cents')::int <> 20000 OR jsonb_array_length(v_res->'registration_ids') <> 2 THEN
    RAISE EXCEPTION 'C5 FAIL: the rest of the cart, got %', v_res;
  END IF;
  IF pg_temp.net_payout(v_t) <> 0 THEN
    RAISE EXCEPTION 'C5 FAIL: the whole cart is charged back';
  END IF;
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p5c', 2);
  v_res := record_chargeback('cb_c5c', 'cb_p5c', 4500, NULL);
  IF NOT (v_res->>'recorded')::boolean OR (v_res->>'booked_cents')::int <> 0 THEN
    RAISE EXCEPTION 'C5 FAIL: unmatched is recorded, unbooked, got %', v_res;
  END IF;
  IF pg_temp.net_payout(v_t) <> 18600 OR tournament_payout_block_reason(v_t) IS DISTINCT FROM 'chargeback_open' THEN
    RAISE EXCEPTION 'C5 FAIL: unmatched books nothing and blocks';
  END IF;

  -- ===== C7: unknown purchase ===============================================
  v_res := record_chargeback('cb_c7', 'cb_no_such_purchase', 10000, NULL);
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'unknown_purchase'
     OR EXISTS (SELECT 1 FROM chargebacks WHERE gateway_chargeback_id = 'cb_c7') THEN
    RAISE EXCEPTION 'C7 FAIL: %', v_res;
  END IF;

  -- ===== C8: close_chargeback refusals ======================================
  IF close_chargeback(v_cb, v_admin) IS DISTINCT FROM 'not_open' THEN
    RAISE EXCEPTION 'C8 FAIL: a reversed chargeback is not open';
  END IF;
  IF close_chargeback(2147483647, v_admin) IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'C8 FAIL: not found';
  END IF;

  -- ===== C9: list_chargebacks ===============================================
  -- C4's later registration has since covered its shortfall.
  SELECT * INTO v_row FROM list_chargebacks() WHERE id = (
    SELECT id FROM chargebacks WHERE gateway_chargeback_id = 'cb_c4');
  IF v_row.status <> 'lost' OR v_row.shortfall_cents <> 0 OR v_row.organizer_loss_cents <> 9300
     OR v_row.player_names <> ARRAY['Player cb_p4-1'] OR v_row.payer_name <> 'Payer cb_p4'
     OR v_row.payment_method <> 'grabpay' OR v_row.organization_name <> 'CB ORG' THEN
    RAISE EXCEPTION 'C9 FAIL: %', v_row;
  END IF;
  SELECT count(*) INTO v_count FROM list_chargebacks(v_t);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'C9 FAIL: one tournament''s chargebacks, got %', v_count;
  END IF;
  IF (SELECT status FROM list_chargebacks() LIMIT 1) <> 'open' THEN
    RAISE EXCEPTION 'C9 FAIL: open first';
  END IF;

  -- ===== C11: eligibility ===================================================
  v_t := pg_temp.ended_tournament(v_org);
  v_attempt := pg_temp.paid_cart(v_t, v_org, 'cb_p11', 2);
  IF EXISTS (SELECT 1 FROM charged_back_registrations(ARRAY[v_t])) THEN
    RAISE EXCEPTION 'C11 FAIL: nobody is charged back yet';
  END IF;
  v_res := record_chargeback('cb_c11', 'cb_p11', 10000, NULL);
  IF ARRAY(SELECT registration_id FROM charged_back_registrations(ARRAY[v_t]))
       <> ARRAY[(v_res->'registration_ids'->>0)::uuid] THEN
    RAISE EXCEPTION 'C11 FAIL: only the player charged back';
  END IF;
  IF (SELECT status FROM registrations WHERE id = (v_res->'registration_ids'->>0)::uuid) <> 'confirmed'
     OR count_taken_seats(v_t) <> 2 THEN
    RAISE EXCEPTION 'C11 FAIL: the registration and its seat stay';
  END IF;
  PERFORM record_chargeback_reversal('cb_c11', 'cb_p11');
  IF EXISTS (SELECT 1 FROM charged_back_registrations(ARRAY[v_t])) THEN
    RAISE EXCEPTION 'C11 FAIL: a dispute won makes the player eligible again';
  END IF;
  v_res := record_chargeback('cb_c11b', 'cb_p11', 20000, NULL);
  PERFORM close_chargeback((v_res->>'chargeback_id')::integer, v_admin);
  IF (SELECT count(*) FROM charged_back_registrations(ARRAY[v_t])) <> 2 THEN
    RAISE EXCEPTION 'C11 FAIL: a dispute lost leaves them not eligible, got %', v_res;
  END IF;
  IF count_taken_seats(v_t) <> 0 OR EXISTS (SELECT 1 FROM get_participant_counts(ARRAY[v_t]))
     OR (SELECT count(*) FROM registrations WHERE tournament_id = v_t AND status = 'confirmed') <> 2 THEN
    RAISE EXCEPTION 'C11 FAIL: a dispute lost frees the seats and keeps the registrations';
  END IF;
  PERFORM record_chargeback_reversal('cb_c11b', 'cb_p11');
  IF count_taken_seats(v_t) <> 2 OR (SELECT count FROM get_participant_counts(ARRAY[v_t])) <> 2
     OR EXISTS (SELECT 1 FROM charged_back_registrations(ARRAY[v_t])) THEN
    RAISE EXCEPTION 'C11 FAIL: a reversal after the loss takes the seats back';
  END IF;

  RAISE NOTICE 'C1–C5, C7–C9, C11 PASS';
END $$;

DO $$
DECLARE
  v_org      uuid := test.organization('CB RLS ORG');
  v_other    uuid := test.organization('CB RLS OTHER');
  v_admin    uuid := test.admin();
  v_owner    uuid := test.account('cb-rls-owner@test.local', 'O', 'C');
  v_outsider uuid := test.account('cb-rls-outsider@test.local', 'X', 'C');
  v_payer    uuid := test.account('cb-rls-payer@test.local', 'P', 'C');
  v_t        uuid;
  v_res      jsonb;
  v_attempt  uuid;
  v_cb       integer;
  v_row      chargebacks;
  v_err      text;
BEGIN
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_outsider, 'owner', v_other);
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'CB RLS', 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'cb-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', 5000);
  v_res := start_checkout(v_payer, v_t,
    jsonb_build_array(jsonb_build_object('player_id', test.player_of(v_payer), 'entry_fee_id', 1)));
  v_attempt := (v_res->>'checkout_attempt_id')::uuid;
  UPDATE checkout_attempts SET gateway_transaction_id = 'cb_rls_purchase' WHERE id = v_attempt;
  PERFORM settle_checkout_attempt(v_attempt, true, 5000, 'fpx_b2c');
  INSERT INTO chargebacks (gateway_chargeback_id, gateway_transaction_id, tournament_id, checkout_attempt_id, amount_cents)
  VALUES ('cb_rls_payment', 'cb_rls_purchase', v_t, v_attempt, 5000)
  RETURNING id INTO v_cb;

  -- ===== C10: close_chargeback and RLS =====================================
  BEGIN
    PERFORM close_chargeback(v_cb, v_owner);
    v_err := 'no error';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE;
  END;
  IF v_err <> '42501' THEN
    RAISE EXCEPTION 'C10 FAIL: an org owner closing a chargeback should be 42501, got %', v_err;
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM chargebacks WHERE id = v_cb) THEN
    RESET ROLE;
    RAISE EXCEPTION 'C10 FAIL: the organizer should read its tournament''s chargeback';
  END IF;
  BEGIN
    UPDATE chargebacks SET status = 'lost', resolved_at = now() WHERE id = v_cb;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM chargebacks WHERE id = v_cb) THEN
    RESET ROLE;
    RAISE EXCEPTION 'C10 FAIL: another organization''s staff should read nothing';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_payer, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM chargebacks WHERE id = v_cb) THEN
    RESET ROLE;
    RAISE EXCEPTION 'C10 FAIL: the payer should read nothing';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM chargebacks WHERE id = v_cb) THEN
    RESET ROLE;
    RAISE EXCEPTION 'C10 FAIL: a platform admin should read every chargeback';
  END IF;
  RESET ROLE;
  IF (SELECT status FROM chargebacks WHERE id = v_cb) <> 'open' THEN
    RAISE EXCEPTION 'C10 FAIL: a client update went through';
  END IF;

  IF close_chargeback(v_cb, v_admin) IS NOT NULL THEN
    RAISE EXCEPTION 'C10 FAIL: an admin should close an open chargeback';
  END IF;
  SELECT * INTO v_row FROM chargebacks WHERE id = v_cb;
  IF v_row.status <> 'lost' OR v_row.resolved_by <> v_admin OR v_row.resolved_at IS NULL THEN
    RAISE EXCEPTION 'C10 FAIL: closed as % by % at %', v_row.status, v_row.resolved_by, v_row.resolved_at;
  END IF;
  IF close_chargeback(v_cb, v_admin) IS DISTINCT FROM 'not_open' THEN
    RAISE EXCEPTION 'C10 FAIL: closing twice should be not_open';
  END IF;
  RAISE NOTICE 'C10 PASS — only an admin closes a chargeback; organizers and admins read them, nobody else';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
