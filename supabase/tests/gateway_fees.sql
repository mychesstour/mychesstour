-- =============================================================================
-- DB regression test: CHIP's fees in the ledger (#1283, ADR 0047)
--
--   F1  a paid checkout with a fee books one checkout and one gateway_fee entry;
--       the webhook again adds nothing
--   F2  four players on one checkout pay one fee, and so does their refund,
--       which points at the checkout refund
--   F3  with no fee in the payload the payment settles and the fee is pending; a
--       later answer books it once. A free entry and a failed payment have none
--   F4  CHIP answering 0 stays pending until it is final, and then there is no
--       entry and nothing pending
--   F5  a refund made in the CHIP dashboard books its fee, and a redelivery adds
--       one the first time lacked
--   F6  a paid payout is pending until its fee is listed; a failed one isn't
--   F7  the organizer's balance is the same with and without fees
--   F8  registering a bank account books one fee, with no tournament; the same
--       account registered again under a new id is another
--   F9  replacing an account that was charged for keeps its last four digits,
--       before and after the fee is known; one never registered is deleted
--   F10 any other entry without a tournament is refused, and a fee has one source
--   F11 an organizer can't read a fee, known or pending; a platform admin can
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

-- A payer with three dependents: their players, the payer's first.
CREATE FUNCTION pg_temp.family(p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  i      integer;
BEGIN
  PERFORM test.account('kr-' || p_name || '@test.local', p_name, 'Payer', v_user);
  FOR i IN 1..3 LOOP
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_user, test.dependent('Kid' || i, p_name, (current_date - interval '10 years')::date), 'parent', 'minor');
  END LOOP;
  RETURN v_user;
END $$;

CREATE FUNCTION pg_temp.players(p_user uuid) RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT test.player_of(p_user) || (
    SELECT array_agg(g.dependent_player_id ORDER BY p.first_name)
    FROM guardianships g JOIN players p ON p.id = g.dependent_player_id
    WHERE g.guardian_user_id = p_user);
$$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got anyelement, p_want anyelement) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_want, p_got;
  END IF;
END $$;

CREATE FUNCTION pg_temp.checkout(p_payer uuid, p_t uuid, p_players uuid[], p_purchase text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := start_checkout(p_payer, p_t,
    (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(p_players) p));
BEGIN
  UPDATE checkout_attempts SET gateway_transaction_id = p_purchase WHERE id = (v_res->>'checkout_attempt_id')::uuid;
  RETURN (v_res->>'checkout_attempt_id')::uuid;
END $$;

CREATE FUNCTION pg_temp.settle(p_checkout uuid, p_fee integer) RETURNS void
LANGUAGE sql AS $$
  SELECT settle_checkout_attempt(p_checkout, true, (SELECT total_gross_cents FROM checkout_attempts WHERE id = p_checkout),
                                 'fpx_b2c', p_fee);
$$;

-- A tournament's entries, in the order they were booked.
CREATE FUNCTION pg_temp.entries(p_t uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(type || ' ' || amount_cents, ', ' ORDER BY id) FROM ledger WHERE tournament_id = p_t;
$$;

CREATE FUNCTION pg_temp.balance(p_t uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT net_collected_cents || '/' || effective_platform_fee_cents || '/' || net_payout_cents || '/' || available_payout_cents(p_t)
  FROM tournament_payout_summary WHERE tournament_id = p_t;
$$;

CREATE FUNCTION pg_temp.replace_account(p_org uuid, p_actor uuid, p_number text) RETURNS uuid
LANGUAGE sql AS $$
  SELECT (set_organization_bank_account(p_org, 'MBBEMYKL', 'Maybank', 'GF Org', p_number, p_actor)->>'id')::uuid;
$$;

DO $$
DECLARE
  v_org   uuid := test.organization('GF ORG');
  v_admin uuid := test.admin();
  v_owner uuid := test.account('gf-owner@test.local', 'Owen', 'Owner');
  v_a     uuid := pg_temp.family('Gia');
  v_p     uuid[] := pg_temp.players(v_a);
  v_t     uuid;
  v_t2    uuid;
  v_c     uuid;
  v_c2    uuid;
  v_ref   integer;
  v_pay   uuid;
  v_pay2  uuid;
  v_acc   uuid;
  v_acc2  uuid;
  v_acc3  uuid;
  v_n     bigint;
  v_total constant text := 'INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, %s) VALUES (%L, %s, %L, %L, %s)';
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization';

  -- ===== F1 =================================================================
  v_t := pg_temp.tournament(v_org, 'F1', 8000);
  v_c := pg_temp.checkout(v_a, v_t, v_p[1:1], 'gf-1');
  PERFORM pg_temp.settle(v_c, 100);
  PERFORM pg_temp.expect('F1 entries', pg_temp.entries(v_t), 'checkout 8000, gateway_fee -100');
  PERFORM pg_temp.settle(v_c, 100);
  PERFORM pg_temp.settle(v_c, 150);
  PERFORM pg_temp.expect('F1 again', pg_temp.entries(v_t), 'checkout 8000, gateway_fee -100');
  PERFORM pg_temp.expect('F1 nothing pending', (SELECT count(*) FROM pending_gateway_fees WHERE checkout_attempt_id = v_c), 0::bigint);
  RAISE NOTICE 'F1 PASS — a payment books its fee once';

  -- ===== F2 =================================================================
  v_t := pg_temp.tournament(v_org, 'F2', 8000);
  v_c := pg_temp.checkout(v_a, v_t, v_p, 'gf-2');
  PERFORM pg_temp.settle(v_c, 100);
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT registration_id, id, 'tournament_cancelled' FROM payments WHERE checkout_attempt_id = v_c;
  SELECT id INTO v_ref FROM checkout_refunds WHERE checkout_attempt_id = v_c;
  PERFORM claim_refund_fire(v_ref, '0');
  PERFORM settle_refund(v_ref, 'gf-r2', false, 100);
  PERFORM pg_temp.expect('F2 failed refund', pg_temp.entries(v_t), 'checkout 32000, gateway_fee -100');
  PERFORM settle_refund(v_ref, 'gf-r2', true, 110);
  PERFORM settle_refund(v_ref, 'gf-r2', true, 110);
  PERFORM pg_temp.expect('F2 entries', pg_temp.entries(v_t),
    'checkout 32000, gateway_fee -100, refund -8000, refund -8000, refund -8000, refund -8000, gateway_fee -110');
  PERFORM pg_temp.expect('F2 source', (SELECT checkout_refund_id FROM ledger WHERE tournament_id = v_t AND amount_cents = -110), v_ref);
  RAISE NOTICE 'F2 PASS — one fee for four players, paid and refunded';

  -- ===== F3 =================================================================
  v_t := pg_temp.tournament(v_org, 'F3', 8000);
  v_c := pg_temp.checkout(v_a, v_t, v_p[1:1], 'gf-3');
  PERFORM pg_temp.settle(v_c, NULL);
  PERFORM pg_temp.expect('F3 settled', pg_temp.entries(v_t), 'checkout 8000');
  PERFORM pg_temp.expect('F3 pending', (SELECT last_asked_at IS NULL FROM pending_gateway_fees WHERE checkout_attempt_id = v_c), true);
  PERFORM pg_temp.expect('F3 asked, no answer', record_gateway_fee(NULL, p_checkout_attempt_id => v_c), 'pending');
  PERFORM pg_temp.expect('F3 asked', (SELECT last_asked_at IS NOT NULL FROM pending_gateway_fees WHERE checkout_attempt_id = v_c), true);
  PERFORM pg_temp.expect('F3 answer', record_gateway_fee(120, p_checkout_attempt_id => v_c), 'booked');
  PERFORM pg_temp.expect('F3 answer again', record_gateway_fee(120, p_checkout_attempt_id => v_c), 'already_booked');
  PERFORM pg_temp.expect('F3 entries', pg_temp.entries(v_t), 'checkout 8000, gateway_fee -120');
  PERFORM pg_temp.expect('F3 done', (SELECT count(*) FROM pending_gateway_fees WHERE checkout_attempt_id = v_c), 0::bigint);
  v_c := pg_temp.checkout(v_a, v_t, v_p[2:2], 'gf-3b');
  PERFORM settle_checkout_attempt(v_c, false, NULL, NULL, 100);
  v_t := pg_temp.tournament(v_org, 'F3 free', 0);
  v_c2 := pg_temp.checkout(v_a, v_t, v_p[1:1], NULL);
  PERFORM pg_temp.settle(v_c2, NULL);
  PERFORM pg_temp.expect('F3 no fee owed',
    (SELECT count(*) FROM pending_gateway_fees WHERE checkout_attempt_id IN (v_c, v_c2))
    + (SELECT count(*) FROM ledger WHERE checkout_attempt_id IN (v_c, v_c2)), 0::bigint);
  RAISE NOTICE 'F3 PASS — a missing fee is added later';

  -- ===== F4 =================================================================
  v_t := pg_temp.tournament(v_org, 'F4', 8000);
  v_c := pg_temp.checkout(v_a, v_t, v_p[1:1], 'gf-4');
  PERFORM pg_temp.settle(v_c, 0);
  PERFORM pg_temp.expect('F4 pending', (SELECT last_answer_cents FROM pending_gateway_fees WHERE checkout_attempt_id = v_c), 0);
  PERFORM pg_temp.expect('F4 final', record_gateway_fee(0, p_checkout_attempt_id => v_c, p_final => true), 'no_fee');
  PERFORM pg_temp.settle(v_c, 0);
  PERFORM pg_temp.expect('F4 nothing left', (SELECT count(*) FROM pending_gateway_fees WHERE checkout_attempt_id = v_c), 0::bigint);
  PERFORM pg_temp.expect('F4 entries', pg_temp.entries(v_t), 'checkout 8000');
  RAISE NOTICE 'F4 PASS — charged nothing is not the same as not known';

  -- ===== F5 =================================================================
  PERFORM record_out_of_band_refund('gf-4', 'gf-r5', 8000, 100);
  PERFORM pg_temp.expect('F5 entries', pg_temp.entries(v_t), 'checkout 8000, refund -8000, gateway_fee -100');
  PERFORM record_out_of_band_refund('gf-3', 'gf-r5b', 8000);
  SELECT id INTO v_ref FROM checkout_refunds WHERE gateway_refund_id = 'gf-r5b';
  PERFORM pg_temp.expect('F5 pending', (SELECT count(*) FROM pending_gateway_fees WHERE checkout_refund_id = v_ref), 1::bigint);
  PERFORM record_out_of_band_refund('gf-3', 'gf-r5b', 8000, 90);
  PERFORM pg_temp.expect('F5 redelivery', (SELECT amount_cents FROM ledger WHERE checkout_refund_id = v_ref), -90);
  PERFORM pg_temp.expect('F5 done', (SELECT count(*) FROM pending_gateway_fees WHERE checkout_refund_id = v_ref), 0::bigint);
  RAISE NOTICE 'F5 PASS — refunds made in the CHIP dashboard too';

  -- ===== F6, F7 =============================================================
  v_t := pg_temp.tournament(v_org, 'F6', 8000);
  PERFORM pg_temp.settle(pg_temp.checkout(v_a, v_t, v_p[1:2], 'gf-6'), 100);
  v_t2 := pg_temp.tournament(v_org, 'F6 no fees', 8000);
  PERFORM pg_temp.settle(pg_temp.checkout(v_a, v_t2, v_p[1:2], 'gf-6b'), NULL);
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at)
  VALUES (v_t, v_org, 5000, 'processing', now()) RETURNING id INTO v_pay;
  PERFORM settle_payout(v_pay, 930001, true, 5000);
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at)
  VALUES (v_t2, v_org, 5000, 'processing', now()) RETURNING id INTO v_pay2;
  PERFORM settle_payout(v_pay2, 930002, true, 5000);
  PERFORM pg_temp.expect('F6 pending', (SELECT count(*) FROM pending_gateway_fees WHERE payout_id IN (v_pay, v_pay2)), 2::bigint);
  PERFORM pg_temp.expect('F6 booked', record_gateway_fee(100, p_payout_id => v_pay), 'booked');
  PERFORM pg_temp.expect('F6 entries', pg_temp.entries(v_t), 'checkout 16000, gateway_fee -100, payout -5000, gateway_fee -100');
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at)
  VALUES (v_t, v_org, 1000, 'processing', now()) RETURNING id INTO v_pay;
  PERFORM settle_payout(v_pay, 930003, false, NULL, NULL, 'rejected');
  PERFORM pg_temp.expect('F6 failed', (SELECT count(*) FROM pending_gateway_fees WHERE payout_id = v_pay), 0::bigint);
  RAISE NOTICE 'F6 PASS — a payout gets the fee once CHIP lists it';
  PERFORM pg_temp.expect('F7', pg_temp.balance(v_t), pg_temp.balance(v_t2));
  RAISE NOTICE 'F7 PASS — fees don''t change what an organizer is owed';

  -- ===== F8 =================================================================
  v_acc := pg_temp.replace_account(v_org, v_owner, '514100000010');
  PERFORM record_bank_account_registration(v_acc, 940001);
  PERFORM settle_bank_account_verification(v_acc, 940001, true, NULL, 'GF Org', true);
  PERFORM pg_temp.expect('F8 pending', (SELECT count(*) FROM pending_gateway_fees WHERE organization_bank_account_id = v_acc), 1::bigint);
  PERFORM pg_temp.expect('F8 booked',
    record_gateway_fee(100, p_organization_bank_account_id => v_acc, p_gateway_bank_account_id => 940001), 'booked');
  PERFORM record_bank_account_registration(v_acc, 940001);
  PERFORM pg_temp.expect('F8 one entry',
    (SELECT string_agg(amount_cents || ' ' || (tournament_id IS NULL) || ' ' || (organization_id = v_org), ',') FROM ledger
     WHERE organization_bank_account_id = v_acc), '-100 true true');
  PERFORM record_bank_account_registration(v_acc, 940002);
  PERFORM pg_temp.expect('F8 again',
    record_gateway_fee(100, p_organization_bank_account_id => v_acc, p_gateway_bank_account_id => 940002), 'booked');
  PERFORM pg_temp.expect('F8 nothing pending', (SELECT count(*) FROM pending_gateway_fees WHERE organization_bank_account_id = v_acc), 0::bigint);
  RAISE NOTICE 'F8 PASS — one fee per registration, without a tournament';

  -- ===== F9 =================================================================
  v_acc2 := pg_temp.replace_account(v_org, v_owner, '514100000020');
  PERFORM pg_temp.expect('F9 masked', (SELECT account_number FROM organization_bank_accounts WHERE id = v_acc), '****0010');
  -- The verdict comes in before we recorded the registration.
  PERFORM settle_bank_account_verification(v_acc2, 940003, false, 'Closed', NULL, false);
  v_acc3 := pg_temp.replace_account(v_org, v_owner, '514100000030');
  PERFORM pg_temp.expect('F9 masked while pending', (SELECT account_number FROM organization_bank_accounts WHERE id = v_acc2), '****0020');
  PERFORM pg_temp.expect('F9 fee of a masked account',
    record_gateway_fee(100, p_organization_bank_account_id => v_acc2, p_gateway_bank_account_id => 940003), 'booked');
  PERFORM pg_temp.replace_account(v_org, v_owner, '514100000040');
  PERFORM pg_temp.expect('F9 never registered', (SELECT count(*) FROM organization_bank_accounts WHERE id = v_acc3), 0::bigint);
  RAISE NOTICE 'F9 PASS — a replaced account that was charged for is masked, not deleted';

  -- ===== F10 ================================================================
  PERFORM pg_temp.expect_error('F10 checkout without tournament', pg_temp.error_of(format(
    'INSERT INTO ledger (type, amount_cents, organization_id, checkout_attempt_id) VALUES (''checkout'', 1, %L, %L)', v_org, v_c2)),
    '23514%chk_ledger_tournament%');
  PERFORM pg_temp.expect_error('F10 payment fee without tournament', pg_temp.error_of(format(
    'INSERT INTO ledger (type, amount_cents, organization_id, checkout_attempt_id) VALUES (''gateway_fee'', -1, %L, %L)', v_org, v_c2)),
    '23514%chk_ledger_tournament%');
  PERFORM pg_temp.expect_error('F10 bank fee with tournament', pg_temp.error_of(format(v_total,
    'organization_bank_account_id, gateway_bank_account_id', 'gateway_fee', -1, v_t, v_org, quote_literal(v_acc) || ', 1')),
    '23514%chk_ledger_tournament%');
  PERFORM pg_temp.expect_error('F10 refund id on a fee', pg_temp.error_of(format(v_total,
    'refund_id', 'gateway_fee', -1, v_t, v_org, (SELECT min(id) FROM refunds))), '23514%chk_ledger_%');
  PERFORM pg_temp.expect_error('F10 two sources', pg_temp.error_of(format(
    'SELECT record_gateway_fee(1, p_payout_id => %L, p_checkout_attempt_id => %L)', v_pay, v_c2)), '22023%');
  PERFORM pg_temp.expect_error('F10 unknown source', pg_temp.error_of(format(
    'SELECT record_gateway_fee(1, p_payout_id => %L)', gen_random_uuid())), 'P0002%');
  RAISE NOTICE 'F10 PASS — only a bank account''s fee has no tournament';

  -- ===== F11 ================================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  SELECT count(*) FILTER (WHERE type = 'gateway_fee') * 1000 + (SELECT count(*) FROM pending_gateway_fees) INTO v_n
  FROM ledger WHERE organization_id = v_org;
  IF v_n <> 0 OR NOT EXISTS (SELECT 1 FROM ledger WHERE organization_id = v_org) THEN
    RESET ROLE; RAISE EXCEPTION 'F11 FAIL: the organizer should read its entries and no fee, got %', v_n;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM ledger WHERE type = 'gateway_fee' AND organization_bank_account_id IS NOT NULL;
  IF v_n < 3 OR NOT EXISTS (SELECT 1 FROM pending_gateway_fees) THEN
    RESET ROLE; RAISE EXCEPTION 'F11 FAIL: an admin should read every fee, read %', v_n;
  END IF;
  RESET ROLE;
  RAISE NOTICE 'F11 PASS — fees are for platform admins only';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
