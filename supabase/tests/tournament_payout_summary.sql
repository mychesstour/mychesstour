-- =============================================================================
-- DB regression test for the tournament_payout_summary view (guards issue
-- #350: the organizer dashboard's Total Revenue / Pending Payout, and the
-- admin dashboard's platform revenue). Since #1119 the view sums the ledger.
--
--   S1 a paid registration counts at its line's gross / fee / net; a pending
--      one counts for nothing
--   S2 a settled payout doesn't reduce revenue, and zeroes the pending payout
--   S3 a settled refund nets out of revenue and the platform fee
--
-- The platform prize pool's columns (S3's prize half) went with platform
-- prize funding in the revised schema. ledger.sql L8 covers adjustments,
-- chargebacks and CHIP's fees.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it builds throwaway fixtures and persists NOTHING.
-- A failing assertion RAISEs an exception (and rolls back); on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_ended boolean) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, timezone,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    CASE WHEN p_ended THEN current_date - 11 ELSE current_date + 30 END,
    CASE WHEN p_ended THEN current_date - 10 ELSE current_date + 31 END,
    CASE WHEN p_ended THEN (current_date - 12)::timestamptz ELSE now() + interval '20 days' END,
    'classical', 5, 'swiss', 90, 0, 100,
    'published', 't-' || gen_random_uuid(),
    CASE WHEN p_ended THEN (current_date - 13)::timestamptz ELSE now() - interval '1 day' END,
    CASE WHEN p_ended THEN (current_date - 12)::timestamptz ELSE now() + interval '20 days' END
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', 10000);
  RETURN v_t;
END $$;

DO $$
DECLARE
  v_org    uuid;
  v_admin  uuid;
  v_t      uuid;
  v_reg    uuid;
  v_payout uuid;
  v_refund integer;
  v_user   uuid;
  v_row    tournament_payout_summary%ROWTYPE;
BEGIN
  -- Entry RM100 (10000c) on the standard plan, 7% borne by the organizer:
  -- a paid registration is gross 10000 / fee 700 / net 9300.
  v_admin := test.admin();
  v_org := test.organization('PAYOUT VIEW ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organizer_agreement_acceptances (organization_id, version)
    VALUES (v_org, current_organizer_agreement_version());
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, gateway_bank_account_id, checked_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100003501', 'verified', 935001, now());

  -- ===== S1: paid counts, pending doesn't ===================================
  v_t := pg_temp.tournament(v_org, 'PV T1', false);
  PERFORM test.paid_registration(v_t);
  v_user := test.account('pv-pending@test.local', 'P', 'V');
  PERFORM test.create_registration_with_payment(test.pid(v_user), v_t, 'standard', 10000);
  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.total_registration_cents <> 10000 THEN
    RAISE EXCEPTION 'S1 FAIL: total_registration_cents=% (expected 10000)', v_row.total_registration_cents;
  END IF;
  IF v_row.effective_platform_fee_cents <> 700 THEN
    RAISE EXCEPTION 'S1 FAIL: effective_platform_fee_cents=% (expected 700, the line''s fee)', v_row.effective_platform_fee_cents;
  END IF;
  IF v_row.net_revenue_cents <> 9300 THEN
    RAISE EXCEPTION 'S1 FAIL: net_revenue_cents=% (expected 9300, the organizer''s part, not gross)', v_row.net_revenue_cents;
  END IF;
  IF v_row.net_payout_cents <> 9300 OR v_row.total_payouts_cents <> 0 THEN
    RAISE EXCEPTION 'S1 FAIL: net_payout_cents=% total_payouts_cents=% (expected 9300 / 0)',
      v_row.net_payout_cents, v_row.total_payouts_cents;
  END IF;
  RAISE NOTICE 'S1 PASS — revenue and payout from the paid line; the pending one is ignored';

  -- ===== S2: a settled payout ===============================================
  v_t := pg_temp.tournament(v_org, 'PV T2', true);
  PERFORM test.paid_registration(v_t);
  v_payout := queue_payout(v_t, NULL, v_admin);
  PERFORM settle_payout(v_payout, 935002, true, 9300, NULL, NULL);
  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.net_revenue_cents <> 9300 THEN
    RAISE EXCEPTION 'S2 FAIL: net_revenue_cents=% (expected 9300, payouts don''t reduce revenue)', v_row.net_revenue_cents;
  END IF;
  IF v_row.total_payouts_cents <> 9300 OR v_row.net_payout_cents <> 0 THEN
    RAISE EXCEPTION 'S2 FAIL: total_payouts_cents=% net_payout_cents=% (expected 9300 / 0)',
      v_row.total_payouts_cents, v_row.net_payout_cents;
  END IF;
  RAISE NOTICE 'S2 PASS — a settled payout zeroes the pending payout';

  -- ===== S3: a settled refund nets out ======================================
  v_t := pg_temp.tournament(v_org, 'PV T3', false);
  PERFORM test.paid_registration(v_t);
  v_reg := test.paid_registration(v_t);
  INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES (v_reg, (SELECT current_payment_id FROM registrations WHERE id = v_reg), 'tournament_cancelled')
    RETURNING id INTO v_refund;
  PERFORM settle_refund(test.checkout_refund(v_refund), 'pv-refund-1', true);
  SELECT * INTO v_row FROM tournament_payout_summary WHERE tournament_id = v_t;
  IF v_row.total_refunded_cents <> 10000 THEN
    RAISE EXCEPTION 'S3 FAIL: total_refunded_cents=% (expected 10000)', v_row.total_refunded_cents;
  END IF;
  IF v_row.net_revenue_cents <> 9300 THEN
    RAISE EXCEPTION 'S3 FAIL: net_revenue_cents=% (expected 9300: two lines net 18600 less one refunded 9300)', v_row.net_revenue_cents;
  END IF;
  IF v_row.effective_platform_fee_cents <> 700 THEN
    RAISE EXCEPTION 'S3 FAIL: effective_platform_fee_cents=% (expected 700: 1400 collected less 700 refunded)', v_row.effective_platform_fee_cents;
  END IF;
  IF v_row.net_payout_cents <> 9300 THEN
    RAISE EXCEPTION 'S3 FAIL: net_payout_cents=% (expected 9300)', v_row.net_payout_cents;
  END IF;
  RAISE NOTICE 'S3 PASS — a refund nets out of revenue and the platform fee';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
