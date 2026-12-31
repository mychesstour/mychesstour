-- =============================================================================
-- DB regression test for the ledger (#1119):
--   L1 settle_checkout_attempt books one checkout entry for the purchase's
--      total, once; a free purchase books none
--   L2 settle_refund books one refund entry for its line's gross, negative,
--      at processed_at; a second settle books nothing
--   L3 settle_payout books one payout entry for what CHIP says left
--   L4 record_chargeback books a chargeback entry per line;
--      record_chargeback_reversal books the reversal; the summary is whole
--      again
--   L5 record_payout_adjustment books an adjustment with its reference;
--      refuses a caller without platform.payout.adjust and a blank reference
--   L6 trg_refunds_booked / trg_payouts_booked: a processed refund or paid
--      payout with no entry is refused at commit
--   L7 CHECKs and uniques: the sign per type, one source per type, a
--      reference only on an adjustment, one fee per source, a purchase
--      booked once
--   L8 tournament_payout_summary from the ledger, gateway fees left out
--   L9 RLS: the organization's payment.read staff read its entries but not
--      CHIP's fees; admins read all; no client writes
--   L10 an entry can't be edited or deleted, by the server either; a purge
--      that sets app.append_only_purge can delete it, not edit it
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

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, p_purchase text, VARIADIC p_players uuid[]) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_res     jsonb := pg_temp.checkout(p_payer, p_t, VARIADIC p_players);
  v_attempt uuid := (v_res->>'checkout_attempt_id')::uuid;
BEGIN
  UPDATE checkout_attempts SET chip_purchase_id = p_purchase WHERE id = v_attempt;
  PERFORM settle_checkout_attempt(v_attempt, true, (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
  RETURN v_attempt;
END $$;

CREATE FUNCTION pg_temp.entries(p_t uuid, p_type ledger_entry_type) RETURNS bigint
LANGUAGE sql AS $$
  SELECT COALESCE(SUM(amount_cents), 0) FROM ledger WHERE tournament_id = p_t AND type = p_type;
$$;

DO $$
DECLARE
  v_owner   uuid := test.account('lg-owner@test.local', 'Lg', 'Owner');
  v_rival   uuid := test.account('lg-rival@test.local', 'Lg', 'Rival');
  v_admin   uuid := test.admin();
  v_org     uuid := test.organization('LG ORG');
  v_rorg    uuid := test.organization('LG RIVAL');
  v_a       uuid := pg_temp.family('lg-a@test.local');
  v_b       uuid := pg_temp.family('lg-b@test.local');
  v_t       uuid;
  v_free    uuid;
  v_att     uuid;
  v_att_b   uuid;
  v_line    bigint;
  v_reg     uuid;
  v_refund  integer;
  v_payout  uuid;
  v_res     jsonb;
  v_entry   ledger;
  v_n       integer;
  v_s       tournament_payout_summary;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard'), (v_rorg, 'standard');
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_rival, 'owner', v_rorg);
  v_t := pg_temp.tournament(v_org, 'LG OPEN', 5000);
  v_free := pg_temp.tournament(v_org, 'LG FREE', 0);

  -- ===== L1: checkout =======================================================
  v_att := pg_temp.paid(v_a, v_t, 'lg-p-a', test.player_of(v_a), pg_temp.dependent_of(v_a));
  SELECT * INTO v_entry FROM ledger WHERE type = 'checkout' AND checkout_attempt_id = v_att;
  IF (v_entry.amount_cents, v_entry.tournament_id, v_entry.organization_id)
     IS DISTINCT FROM (10000, v_t, v_org) THEN
    RAISE EXCEPTION 'L1 FAIL: one checkout entry for the total, got %', row_to_json(v_entry);
  END IF;
  PERFORM settle_checkout_attempt(v_att, true, 10000, 'fpx_b2c');
  IF (SELECT count(*) FROM ledger WHERE checkout_attempt_id = v_att) <> 1 THEN
    RAISE EXCEPTION 'L1 FAIL: a second settle should book nothing';
  END IF;
  PERFORM pg_temp.paid(v_b, v_free, 'lg-p-free', test.player_of(v_b));
  IF EXISTS (SELECT 1 FROM ledger WHERE tournament_id = v_free) THEN
    RAISE EXCEPTION 'L1 FAIL: a free purchase books nothing';
  END IF;
  RAISE NOTICE 'L1 PASS — a paid purchase is booked once for its total; a free one isn''t';

  -- ===== L2: refund =========================================================
  SELECT p.id, p.registration_id INTO v_line, v_reg
  FROM payments p WHERE p.checkout_attempt_id = v_att ORDER BY p.id LIMIT 1;
  PERFORM set_config('app.reschedule_tournament_id', v_t::text, true);
  INSERT INTO refunds (registration_id, payment_id, reason) VALUES (v_reg, v_line, 'tournament_rescheduled')
  RETURNING id INTO v_refund;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
  v_res := settle_refund(test.checkout_refund(v_refund), 'lg-r-1', true);
  SELECT * INTO v_entry FROM ledger WHERE type = 'refund' AND refund_id = v_refund;
  IF (v_entry.amount_cents, v_entry.payment_id, v_entry.created_at)
     IS DISTINCT FROM (-5000, v_line, (SELECT processed_at FROM checkout_refunds WHERE id = test.checkout_refund(v_refund))) THEN
    RAISE EXCEPTION 'L2 FAIL: one refund entry for the line, at processed_at, got %', row_to_json(v_entry);
  END IF;
  PERFORM settle_refund(test.checkout_refund(v_refund), 'lg-r-1', true);
  IF (SELECT count(*) FROM ledger WHERE refund_id = v_refund) <> 1 THEN
    RAISE EXCEPTION 'L2 FAIL: a second settle should book nothing';
  END IF;
  RAISE NOTICE 'L2 PASS — a settled refund is booked once for its line''s gross';

  -- ===== L3: payout =========================================================
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at, chip_send_instruction_id)
  VALUES (v_t, v_org, 3000, 'processing', now(), 9101) RETURNING id INTO v_payout;
  v_res := settle_payout(v_payout, 9101, true, 2900);
  IF pg_temp.entries(v_t, 'payout') <> -2900
     OR (SELECT status FROM payouts WHERE id = v_payout) <> 'paid'
     OR (v_res->>'amount_cents')::integer <> 2900 THEN
    RAISE EXCEPTION 'L3 FAIL: the payout entry should hold what CHIP says left, got %', v_res;
  END IF;
  RAISE NOTICE 'L3 PASS — a paid payout is booked for what CHIP says left';

  -- ===== L4: chargeback and reversal ========================================
  v_att_b := pg_temp.paid(v_b, v_t, 'lg-p-b', test.player_of(v_b));
  SELECT * INTO v_s FROM tournament_payout_summary WHERE tournament_id = v_t;
  v_res := record_chargeback('lg-cb-1', 'lg-p-b', 5000, 'fpx_b2c');
  IF (v_res->>'booked_cents')::integer <> 5000 OR pg_temp.entries(v_t, 'chargeback') <> -5000 THEN
    RAISE EXCEPTION 'L4 FAIL: the line should be charged back, got %', v_res;
  END IF;
  IF (SELECT net_revenue_cents FROM tournament_payout_summary WHERE tournament_id = v_t) >= v_s.net_revenue_cents THEN
    RAISE EXCEPTION 'L4 FAIL: a chargeback should take the line off net revenue';
  END IF;
  v_res := record_chargeback_reversal('lg-cb-1', 'lg-p-b');
  IF (v_res->>'restored_cents')::integer <> 5000 OR pg_temp.entries(v_t, 'chargeback_reversal') <> 5000 THEN
    RAISE EXCEPTION 'L4 FAIL: the reversal should book the line back, got %', v_res;
  END IF;
  IF (SELECT (net_revenue_cents, net_payout_cents, total_charged_back_cents) FROM tournament_payout_summary WHERE tournament_id = v_t)
     IS DISTINCT FROM (v_s.net_revenue_cents, v_s.net_payout_cents, 0::bigint) THEN
    RAISE EXCEPTION 'L4 FAIL: after the reversal the summary should be as before the dispute';
  END IF;
  PERFORM record_chargeback_reversal('lg-cb-1', 'lg-p-b');
  IF (SELECT count(*) FROM ledger WHERE type = 'chargeback_reversal' AND tournament_id = v_t) <> 1 THEN
    RAISE EXCEPTION 'L4 FAIL: a repeated reversal should book nothing';
  END IF;
  RAISE NOTICE 'L4 PASS — a chargeback books the line out and its reversal books it back, once';

  -- ===== L5: adjustment =====================================================
  PERFORM pg_temp.expect_error('L5 forbidden',
    pg_temp.error_of(format('SELECT record_payout_adjustment(%L, 500, ''MBB TRX1'', %L)', v_t, v_owner)), '42501%ADJUSTMENT_FORBIDDEN%');
  PERFORM pg_temp.expect_error('L5 blank reference',
    pg_temp.error_of(format('SELECT record_payout_adjustment(%L, 500, ''  '', %L)', v_t, v_admin)), '22023%ADJUSTMENT_REFERENCE_REQUIRED%');
  PERFORM pg_temp.expect_error('L5 negative',
    pg_temp.error_of(format('SELECT record_payout_adjustment(%L, -5, ''MBB TRX1'', %L)', v_t, v_admin)), '22023%ADJUSTMENT_AMOUNT_INVALID%');
  v_res := record_payout_adjustment(v_t, 500, ' MBB TRX1 ', v_admin);
  SELECT * INTO v_entry FROM ledger WHERE id = (v_res->>'ledger_id')::bigint;
  IF (v_entry.type, v_entry.amount_cents, v_entry.manual_reference, v_entry.organization_id)
     IS DISTINCT FROM ('adjustment'::ledger_entry_type, 500, 'MBB TRX1'::text, v_org) THEN
    RAISE EXCEPTION 'L5 FAIL: the adjustment entry, got %', row_to_json(v_entry);
  END IF;
  RAISE NOTICE 'L5 PASS — an adjustment is booked with its reference; bad ones are refused';

  -- ===== L6: booked triggers ================================================
  SELECT p.id, p.registration_id INTO v_line, v_reg
  FROM payments p WHERE p.checkout_attempt_id = v_att ORDER BY p.id DESC LIMIT 1;
  PERFORM set_config('app.reschedule_tournament_id', v_t::text, true);
  INSERT INTO refunds (registration_id, payment_id, reason) VALUES (v_reg, v_line, 'tournament_rescheduled')
  RETURNING id INTO v_refund;
  PERFORM set_config('app.reschedule_tournament_id', '', true);
  PERFORM pg_temp.expect_error('L6 refund not booked',
    pg_temp.error_of(format('SET CONSTRAINTS trg_refunds_booked IMMEDIATE; UPDATE checkout_refunds SET processed_at = now() WHERE id = %s', test.checkout_refund(v_refund))),
    '23514%REFUND_NOT_BOOKED%');
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at, chip_send_instruction_id)
  VALUES (v_t, v_org, 1000, 'processing', now(), 9102) RETURNING id INTO v_payout;
  PERFORM pg_temp.expect_error('L6 payout not booked',
    pg_temp.error_of(format('SET CONSTRAINTS trg_payouts_booked IMMEDIATE; UPDATE payouts SET status = ''paid'', processed_at = now() WHERE id = %L', v_payout)),
    '23514%PAYOUT_NOT_BOOKED%');
  SET CONSTRAINTS ALL DEFERRED;
  RAISE NOTICE 'L6 PASS — a refund processed or a payout paid with no ledger entry is refused';

  -- ===== L7: CHECKs and uniques =============================================
  PERFORM pg_temp.expect_error('L7 checkout sign',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id) VALUES (''checkout'', -1, %L, %L, %L)', v_t, v_org, v_att)),
    '23514%chk_ledger_amount_sign%');
  PERFORM pg_temp.expect_error('L7 checkout twice',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id) VALUES (''checkout'', 1, %L, %L, %L)', v_t, v_org, v_att)),
    '23505%uq_ledger_checkout%');
  PERFORM pg_temp.expect_error('L7 refund without line',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, refund_id) VALUES (''refund'', -1, %L, %L, %s)', v_t, v_org, v_refund)),
    '23514%chk_ledger_payment%');
  PERFORM pg_temp.expect_error('L7 payout id on a checkout',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id, payout_id) VALUES (''checkout'', 1, %L, %L, %L, %L)', v_t, v_org, v_att_b, v_payout)),
    '23514%chk_ledger_payout%');
  PERFORM pg_temp.expect_error('L7 adjustment without reference',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id) VALUES (''adjustment'', 1, %L, %L)', v_t, v_org)),
    '23514%chk_ledger_manual_reference%');
  PERFORM pg_temp.expect_error('L7 fee with two sources',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id, payout_id) VALUES (''gateway_fee'', -1, %L, %L, %L, %L)', v_t, v_org, v_att, v_payout)),
    '23514%chk_ledger_gateway_fee%');
  INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id)
  VALUES ('gateway_fee', -150, v_t, v_org, v_att);
  PERFORM pg_temp.expect_error('L7 fee twice',
    pg_temp.error_of(format('INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id) VALUES (''gateway_fee'', -150, %L, %L, %L)', v_t, v_org, v_att)),
    '23505%uq_ledger_gateway_fee%');
  RAISE NOTICE 'L7 PASS — signs, sources, references and uniques are checked';

  -- ===== L8: summary ========================================================
  SELECT * INTO v_s FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF (v_s.total_registration_cents, v_s.total_refunded_cents, v_s.total_payouts_cents, v_s.total_adjustment_cents,
      v_s.net_collected_cents)
     IS DISTINCT FROM (15000::bigint, 5000::bigint, 2900::bigint, 500::bigint, 10000::bigint) THEN
    RAISE EXCEPTION 'L8 FAIL: summary %', row_to_json(v_s);
  END IF;
  IF v_s.net_payout_cents <> v_s.net_revenue_cents - 2900 + 500 THEN
    RAISE EXCEPTION 'L8 FAIL: net payout should be net revenue less payouts plus adjustments, got %', row_to_json(v_s);
  END IF;
  RAISE NOTICE 'L8 PASS — the summary sums the ledger, CHIP''s fee left out';

  -- ===== L9: RLS ============================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM ledger WHERE tournament_id = v_t;
  IF v_n <> 7 OR EXISTS (SELECT 1 FROM ledger WHERE type = 'gateway_fee') THEN
    RESET ROLE; RAISE EXCEPTION 'L9 FAIL: the organizer should read its 7 entries and no fee, read %', v_n;
  END IF;
  BEGIN
    INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, manual_reference)
    VALUES ('adjustment', 1, v_t, v_org, 'x');
    RESET ROLE; RAISE EXCEPTION 'L9 FAIL: a client wrote the ledger';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rival, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM ledger) THEN
    RESET ROLE; RAISE EXCEPTION 'L9 FAIL: another organization read the ledger';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM ledger WHERE tournament_id = v_t;
  IF v_n <> 8 THEN RESET ROLE; RAISE EXCEPTION 'L9 FAIL: an admin should read all 8 entries, read %', v_n; END IF;
  RESET ROLE;
  RAISE NOTICE 'L9 PASS — organizers read their entries but not fees; admins read all; no client writes';

  -- ===== L10: append-only ===================================================
  PERFORM pg_temp.expect_error('L10 edit',
    pg_temp.error_of(format('UPDATE ledger SET amount_cents = amount_cents + 1 WHERE tournament_id = %L', v_t)), '55000 APPEND_ONLY: ledger%');
  PERFORM pg_temp.expect_error('L10 delete',
    pg_temp.error_of(format('DELETE FROM ledger WHERE tournament_id = %L', v_t)), '55000 APPEND_ONLY: ledger%');
  IF (SELECT count(*) FROM ledger WHERE tournament_id = v_t) <> 8 THEN
    RAISE EXCEPTION 'L10 FAIL: the entries changed';
  END IF;
  PERFORM set_config('app.append_only_purge', 'on', true);
  PERFORM pg_temp.expect_error('L10 purge edit',
    pg_temp.error_of(format('UPDATE ledger SET amount_cents = amount_cents + 1 WHERE tournament_id = %L', v_t)), '55000 APPEND_ONLY: ledger%');
  DELETE FROM ledger WHERE tournament_id = v_t;
  PERFORM set_config('app.append_only_purge', '', true);
  IF EXISTS (SELECT 1 FROM ledger WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'L10 FAIL: a purge deleted nothing';
  END IF;
  RAISE NOTICE 'L10 PASS — an entry is never edited, and only a purge deletes it';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
