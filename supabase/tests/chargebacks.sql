-- =============================================================================
-- Chargebacks (#916, 006_payment_functions.sql):
--   C1  a chargeback on a one-line purchase books the line, lowers the payout
--       figures by its net, and blocks payouts and early payouts
--   C2  a redelivered event is a no-op
--   C3  a reversal restores the figures and lifts the block, and leaves the
--       chargeback line failed with no paid_at (#953); a redelivery, or a
--       reversal under a new CHIP id, is a no-op
--   C4  after a payout, the chargeback is a repayable shortfall; closing it as
--       lost lifts the block, and later revenue nets against the shortfall
--   C5  on a cart: the amount of one line books that line, the whole cart books
--       every line, anything else is recorded open and books nothing
--   C6  a prize funding chargeback lowers what the pool counts as funded,
--       stops registration on a platform pool, and leaves that funder out of a
--       return; its reversal puts it back
--   C7  an unknown purchase is reported, not recorded
--   C8  close_chargeback refuses a chargeback that isn't open, or isn't there
--   C9  list_chargebacks names the players, payer and shortfall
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
    p_org, 'CB T', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    current_date - 11, current_date - 10, (current_date - 12)::timestamptz,
    'classical', 5, 'swiss', 90, 0, 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 12)::timestamptz) - interval '1 day'), ((current_date - 12)::timestamptz)
  ) RETURNING id;
$$;

-- A paid checkout attempt of p_lines registrations at RM100 each (net 9200),
-- under CHIP purchase p_purchase. Returns the attempt id.
CREATE FUNCTION pg_temp.paid_cart(p_t uuid, p_org uuid, p_purchase text, p_lines integer)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_payer   uuid;
  v_player  uuid;
  v_reg     uuid;
  v_pay     uuid;
  v_attempt uuid;
BEGIN
  v_payer := test.account('cb-payer-' || p_purchase || '@test.local', 'Payer', p_purchase);
  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at, chip_purchase_id, status, paid_at)
    VALUES (p_t, v_payer, 10000 * p_lines, now() + interval '10 minutes', p_purchase, 'paid', now()) RETURNING id INTO v_attempt;
  FOR i IN 1..p_lines LOOP
    v_player := test.account('cb-' || p_purchase || '-' || i || '@test.local', 'Player', p_purchase || '-' || i);
    INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (p_t, 1, 'standard', 10000) ON CONFLICT DO NOTHING;
    INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status, confirmed_at)
      VALUES (test.pid(v_player), p_t, 1, 'confirmed', now())
    RETURNING id INTO v_reg;
    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents,
      status, paid_at, checkout_attempt_id, payment_method, created_at, fee_tier
    ) VALUES (
      'registration', p_t, v_reg, v_player, p_org, 10000, 800, 9200, 'paid', now(), v_attempt, 'visa',
      now() + make_interval(secs => i), 'standard'
    ) RETURNING id INTO v_pay;
    UPDATE registrations SET current_payment_id = v_pay WHERE id = v_reg;
  END LOOP;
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

CREATE FUNCTION pg_temp.fund(p_t uuid, p_funder text, p_amount integer, p_purchase text)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_purchase_id)
    VALUES (p_t, p_funder, lower(p_funder) || '@sponsor.test', p_amount, p_purchase)
    RETURNING id INTO v_id;
  PERFORM settle_prize_funding(v_id, true, p_amount);
  RETURN v_id;
END $$;

DO $$
DECLARE
  v_org     uuid;
  v_admin   uuid;
  v_t       uuid;
  v_attempt uuid;
  v_res     jsonb;
  v_cb      integer;
  v_payout  uuid;
  v_f1      uuid;
  v_f2      uuid;
  v_pos     record;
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
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, checked_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100009161', 'verified', 991601, now());

  -- ===== C1: a one-line purchase ============================================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p1', 1);
  PERFORM pg_temp.paid_cart(v_t, v_org, 'cb_p1b', 1);
  IF pg_temp.net_payout(v_t) <> 18400 OR NOT pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C1 FAIL: fixture';
  END IF;
  v_res := record_chargeback('cb_c1', 'cb_p1', 10000, 'visa');
  IF NOT (v_res->>'recorded')::boolean OR (v_res->>'booked_cents')::int <> 10000
     OR (v_res->>'organizer_loss_cents')::int <> 9200 OR v_res->>'kind' <> 'registration'
     OR jsonb_array_length(v_res->'registration_ids') <> 1 THEN
    RAISE EXCEPTION 'C1 FAIL: recorded %', v_res;
  END IF;
  v_cb := (v_res->>'chargeback_id')::integer;
  IF pg_temp.net_payout(v_t) <> 9200 THEN
    RAISE EXCEPTION 'C1 FAIL: net payout is %, expected 9200', pg_temp.net_payout(v_t);
  END IF;
  IF (SELECT effective_platform_fee_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 800
     OR (SELECT total_charged_back_cents FROM tournament_payout_summary WHERE tournament_id = v_t) <> 10000 THEN
    RAISE EXCEPTION 'C1 FAIL: fee and charged-back totals';
  END IF;
  IF tournament_payout_block_reason(v_t) IS DISTINCT FROM 'chargeback_open' OR pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C1 FAIL: an open chargeback blocks payouts';
  END IF;
  IF early_payout_problem(v_t) IS DISTINCT FROM 'chargeback_open' THEN
    RAISE EXCEPTION 'C1 FAIL: and early payouts, got %', early_payout_problem(v_t);
  END IF;
  IF (SELECT r.status FROM registrations r JOIN payments p ON p.registration_id = r.id
      WHERE p.chargeback_id = v_cb) <> 'confirmed' THEN
    RAISE EXCEPTION 'C1 FAIL: the registration stays confirmed';
  END IF;

  -- ===== C2: a redelivery ===================================================
  v_res := record_chargeback('cb_c1', 'cb_p1', 10000, 'visa');
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'already_recorded'
     OR (v_res->>'chargeback_id')::integer <> v_cb THEN
    RAISE EXCEPTION 'C2 FAIL: %', v_res;
  END IF;
  IF (SELECT count(*) FROM payments WHERE type = 'chargeback' AND tournament_id = v_t) <> 1 THEN
    RAISE EXCEPTION 'C2 FAIL: booked twice';
  END IF;

  -- ===== C3: a reversal =====================================================
  v_res := record_chargeback_reversal('cb_c1', 'cb_p1');
  IF NOT (v_res->>'recorded')::boolean OR (v_res->>'restored_cents')::int <> 10000 THEN
    RAISE EXCEPTION 'C3 FAIL: %', v_res;
  END IF;
  IF pg_temp.net_payout(v_t) <> 18400 OR tournament_payout_block_reason(v_t) IS NOT NULL OR NOT pg_temp.listed(v_t) THEN
    RAISE EXCEPTION 'C3 FAIL: the reversal restores and unblocks';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payments p JOIN chargebacks c ON c.id = p.chargeback_id
     WHERE c.chip_payment_id = 'cb_c1' AND (p.status <> 'failed' OR p.paid_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'C3 FAIL: the reversed chargeback line is not failed with no paid_at';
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
  PERFORM settle_payout(v_payout, 916004, true, 9200, NULL, NULL);
  v_res := record_chargeback('cb_c4', 'cb_p4', 10000, 'grabpay');
  IF (v_res->>'shortfall_cents')::int <> 9200 OR pg_temp.net_payout(v_t) <> -9200 OR available_payout_cents(v_t) <> 0 THEN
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
       SELECT registration_id FROM payments WHERE checkout_attempt_id = v_attempt ORDER BY created_at LIMIT 1) THEN
    RAISE EXCEPTION 'C5 FAIL: the earliest line';
  END IF;
  IF (SELECT payment_method FROM payments WHERE chargeback_id = (v_res->>'chargeback_id')::integer) <> 'visa' THEN
    RAISE EXCEPTION 'C5 FAIL: the method falls back to the line''s';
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
  IF pg_temp.net_payout(v_t) <> 18400 OR tournament_payout_block_reason(v_t) IS DISTINCT FROM 'chargeback_open' THEN
    RAISE EXCEPTION 'C5 FAIL: unmatched books nothing and blocks';
  END IF;

  -- ===== C6: prize funding ==================================================
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, timezone,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'CB POOL', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 5, 'swiss', 90, 0, jsonb_build_object(
      'categories', jsonb_build_array(jsonb_build_object(
        'name', 'Open',
        'funding', jsonb_build_object('source', 'sponsor', 'funder_name', 'Acme'),
        'entries', jsonb_build_array(jsonb_build_object('place', '1st', 'amount_cents', 50000))
      )),
      'special', '[]'::jsonb,
      'distribution', 'platform'
    ),
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;
  v_f1 := pg_temp.fund(v_t, 'Acme', 30000, 'cb_f1');
  v_f2 := pg_temp.fund(v_t, 'Beta', 20000, 'cb_f2');
  IF prize_pool_blocks_registration(v_t) THEN
    RAISE EXCEPTION 'C6 FAIL: fixture is fully funded';
  END IF;
  v_res := record_chargeback('cb_c6', 'cb_f1', 30000, 'visa');
  IF v_res->>'kind' <> 'prize_funding' OR (v_res->>'booked_cents')::int <> 30000 THEN
    RAISE EXCEPTION 'C6 FAIL: %', v_res;
  END IF;
  SELECT * INTO v_pos FROM prize_pool_position(v_t);
  IF v_pos.funded_cents <> 20000 OR v_pos.fully_funded OR v_pos.available_cents <> 20000 THEN
    RAISE EXCEPTION 'C6 FAIL: funded %, available %', v_pos.funded_cents, v_pos.available_cents;
  END IF;
  IF NOT prize_pool_blocks_registration(v_t) THEN
    RAISE EXCEPTION 'C6 FAIL: a short platform pool stops registration';
  END IF;
  IF tournament_payout_block_reason(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'C6 FAIL: a prize funding chargeback does not block the organizer';
  END IF;
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  v_res := queue_prize_pool_return(v_t);
  IF EXISTS (SELECT 1 FROM prize_returns WHERE prize_funding_id = v_f1)
     OR (SELECT SUM(amount_cents) FROM prize_returns WHERE prize_funding_id = v_f2) <> 20000 THEN
    RAISE EXCEPTION 'C6 FAIL: only Beta is returned to, got %', v_res;
  END IF;
  DELETE FROM prize_returns WHERE tournament_id = v_t;
  UPDATE tournaments SET status = 'published' WHERE id = v_t;
  PERFORM record_chargeback_reversal('cb_c6', 'cb_f1');
  IF (SELECT funded_cents FROM prize_pool_position(v_t)) <> 50000 OR prize_pool_blocks_registration(v_t) THEN
    RAISE EXCEPTION 'C6 FAIL: the reversal puts the funding back';
  END IF;

  -- ===== C7: unknown purchase ===============================================
  v_res := record_chargeback('cb_c7', 'cb_no_such_purchase', 10000, NULL);
  IF (v_res->>'recorded')::boolean OR v_res->>'reason' <> 'unknown_purchase'
     OR EXISTS (SELECT 1 FROM chargebacks WHERE chip_payment_id = 'cb_c7') THEN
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
    SELECT id FROM chargebacks WHERE chip_payment_id = 'cb_c4');
  IF v_row.status <> 'lost' OR v_row.shortfall_cents <> 0 OR v_row.organizer_loss_cents <> 9200
     OR v_row.player_names <> ARRAY['Player cb_p4-1'] OR v_row.payer_name <> 'Payer cb_p4'
     OR v_row.payment_method <> 'grabpay' OR v_row.organization_name <> 'CB ORG' THEN
    RAISE EXCEPTION 'C9 FAIL: %', v_row;
  END IF;
  SELECT payer_name INTO v_row FROM list_chargebacks() WHERE id = (
    SELECT id FROM chargebacks WHERE chip_payment_id = 'cb_c6');
  IF v_row.payer_name <> 'Acme' THEN
    RAISE EXCEPTION 'C9 FAIL: a prize funding chargeback names the funder';
  END IF;
  SELECT count(*) INTO v_count FROM list_chargebacks(v_t);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'C9 FAIL: one tournament''s chargebacks, got %', v_count;
  END IF;
  IF (SELECT status FROM list_chargebacks() LIMIT 1) <> 'open' THEN
    RAISE EXCEPTION 'C9 FAIL: open first';
  END IF;

  RAISE NOTICE 'C1–C9 PASS';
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
  UPDATE checkout_attempts SET chip_purchase_id = 'cb_rls_purchase' WHERE id = v_attempt;
  PERFORM settle_checkout_attempt(v_attempt, true, 5000, 'fpx_b2c');
  INSERT INTO chargebacks (chip_payment_id, chip_purchase_id, tournament_id, checkout_attempt_id, amount_cents)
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
