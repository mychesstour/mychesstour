-- =============================================================================
-- Automatic payout top-ups (#915, 0187_payouts_functions.sql):
--   T1  an admin pays part of the balance; the sweep then lists the rest and
--       queue_payout pays it as a second automatic payout
--   T2  a remainder below the minimum is never listed, and queue_payout
--       refuses it
--   T3  a registration that settles after a full payout is listed and paid
--   T4  a fully paid tournament is never listed, so a rerun queues nothing
--   T5  never two in progress: queue_payout answers NULL while one is pending,
--       the index refuses a hand-rolled second one, and a paid one coexists
--       with a pending one
--   T6  the admin's candidate list shows a tournament with a paid automatic
--       payout and money left, and hides one with a payout in progress
--   T7  three failures in a row at one bank account take a tournament off the
--       sweep's list, not the admin's; a payout an admin sends, or a new
--       account, brings it back. Failures before the send don't count, nor do
--       another tournament's
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

-- A 10000-sen paid registration leaves 9300 for the organizer (7%).
CREATE FUNCTION pg_temp.add_paid_registration(p_t uuid, p_org uuid) RETURNS uuid
LANGUAGE sql AS $$
  SELECT test.paid_registration(p_t, 10000);
$$;

CREATE FUNCTION pg_temp.ended_tournament(p_org uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, timezone,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'TOPUP T ' || gen_random_uuid(), 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    current_date - 11, current_date - 10, (current_date - 12)::timestamptz,
    'classical', 5, 'swiss', 90, 0, 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 12)::timestamptz) - interval '1 day'), ((current_date - 12)::timestamptz)
  ) RETURNING id INTO v_t;
  PERFORM pg_temp.add_paid_registration(v_t, p_org);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.listed(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  SELECT available_cents FROM list_payable_tournaments(3, 1000) WHERE tournament_id = p_t;
$$;

CREATE FUNCTION pg_temp.paid(p_payout uuid, p_instruction bigint) RETURNS void
LANGUAGE sql AS $$
  SELECT settle_payout(p_payout, p_instruction, true,
                       (SELECT amount_cents FROM payouts WHERE id = p_payout), NULL, NULL);
$$;

-- now() doesn't move inside the test, so a failure is dated p_days_ago.
CREATE FUNCTION pg_temp.failed(p_payout uuid, p_instruction bigint, p_days_ago integer) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF claim_payout_send(p_payout) IS NOT NULL THEN
    RAISE EXCEPTION 'could not claim payout %', p_payout;
  END IF;
  PERFORM settle_payout(p_payout, p_instruction, false, NULL, NULL, 'send_instruction_rejected');
  UPDATE payouts SET processed_at = now() - make_interval(days => p_days_ago) WHERE id = p_payout;
END $$;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;

DO $$
DECLARE
  v_org   uuid;
  v_admin uuid;
  v_t     uuid;
  v_other uuid;
  v_first uuid;
  v_next  uuid;
  v_err   text;
  v_count integer;
BEGIN
  v_admin := test.account('topup-admin@test.local', 'A', 'T');
  v_org := test.organization('TOPUP ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  UPDATE organizations SET email = 'topup-org@test.local' WHERE id = v_org;
  INSERT INTO organizer_agreement_acceptances (organization_id, version) VALUES (v_org, current_organizer_agreement_version());
  PERFORM test.grant(v_admin, 'platform_admin');
  PERFORM test.grant(v_admin, 'owner', v_org);
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, gateway_bank_account_id, checked_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100009151', 'verified', 991501, now());

  -- ===== T1: a partial admin payout, then the rest ===========================
  v_t := pg_temp.ended_tournament(v_org);
  v_first := queue_payout(v_t, 4000, v_admin);
  PERFORM pg_temp.paid(v_first, 915001);
  IF pg_temp.listed(v_t) IS DISTINCT FROM 5300 THEN
    RAISE EXCEPTION 'T1 FAIL: the sweep lists the rest, got %', pg_temp.listed(v_t);
  END IF;
  v_next := queue_payout(v_t, NULL, NULL);
  IF v_next IS NULL OR (SELECT amount_cents FROM payouts WHERE id = v_next) <> 5300 THEN
    RAISE EXCEPTION 'T1 FAIL: the top-up is the rest of the balance';
  END IF;
  IF (SELECT superseded_by FROM payouts WHERE id = v_first) IS NOT NULL THEN
    RAISE EXCEPTION 'T1 FAIL: a paid payout is not superseded by a top-up';
  END IF;
  PERFORM pg_temp.paid(v_next, 915002);
  IF available_payout_cents(v_t) <> 0 OR pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T1 FAIL: everything is paid';
  END IF;

  -- ===== T2: a remainder below the minimum ===================================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid(queue_payout(v_t, 8500, v_admin), 915003);
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T2 FAIL: an 800-sen remainder is not listed';
  END IF;
  v_err := pg_temp.error_of(format('SELECT queue_payout(%L, NULL, NULL)', v_t));
  IF v_err NOT LIKE 'PAYOUT_BELOW_MINIMUM: 800 cents%' THEN
    RAISE EXCEPTION 'T2 FAIL: queue_payout refuses it, got %', v_err;
  END IF;

  -- ===== T3: a late registration after a full payout =========================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid(queue_payout(v_t, NULL, NULL), 915004);
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T3 FAIL: nothing is left after the full payout';
  END IF;
  PERFORM pg_temp.add_paid_registration(v_t, v_org);
  IF pg_temp.listed(v_t) IS DISTINCT FROM 9300 THEN
    RAISE EXCEPTION 'T3 FAIL: the late registration is listed, got %', pg_temp.listed(v_t);
  END IF;
  v_next := queue_payout(v_t, NULL, NULL);
  IF v_next IS NULL OR (SELECT amount_cents FROM payouts WHERE id = v_next) <> 9300 THEN
    RAISE EXCEPTION 'T3 FAIL: and paid';
  END IF;
  PERFORM pg_temp.paid(v_next, 915005);

  -- ===== T4: a rerun on fully paid tournaments queues nothing ================
  SELECT count(*) INTO v_count FROM list_payable_tournaments(3, 1000) l
    JOIN tournaments t ON t.id = l.tournament_id WHERE t.organization_id = v_org;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'T4 FAIL: % fully paid tournament(s) listed', v_count;
  END IF;

  -- ===== T5: never two in progress ===========================================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid(queue_payout(v_t, 3000, v_admin), 915006);
  v_next := queue_payout(v_t, 2000, v_admin);
  IF v_next IS NULL THEN
    RAISE EXCEPTION 'T5 FAIL: a top-up queues beside a paid payout';
  END IF;
  IF queue_payout(v_t, 1000, v_admin) IS NOT NULL THEN
    RAISE EXCEPTION 'T5 FAIL: a second payout in progress was queued';
  END IF;
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T5 FAIL: a tournament with a payout in progress is not listed';
  END IF;
  BEGIN
    INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents)
      VALUES (v_t, v_org, 1000);
    RAISE EXCEPTION 'T5 FAIL: the index let a second payout in progress in';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- ===== T6: the admin's candidates ==========================================
  IF EXISTS (SELECT 1 FROM list_admin_payout_candidates() WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'T6 FAIL: a payout in progress hides the tournament from the candidates';
  END IF;
  PERFORM pg_temp.paid(v_next, 915007);
  IF (SELECT available_cents FROM list_admin_payout_candidates() WHERE tournament_id = v_t) IS DISTINCT FROM 4300 THEN
    RAISE EXCEPTION 'T6 FAIL: the rest is a candidate again';
  END IF;

  -- ===== T7: failures in a row ===============================================
  v_t := pg_temp.ended_tournament(v_org);
  v_other := pg_temp.ended_tournament(v_org);
  FOR i IN 1..3 LOOP
    IF pg_temp.listed(v_t) IS DISTINCT FROM 9300 THEN
      RAISE EXCEPTION 'T7 FAIL: after % failure(s) the sweep still tries, got %', i - 1, pg_temp.listed(v_t);
    END IF;
    PERFORM pg_temp.failed(queue_payout(v_t, NULL, NULL), 915100 + i, 10 - i);
  END LOOP;
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T7 FAIL: a third failure in a row stops the sweep';
  END IF;
  IF pg_temp.listed(v_other) IS DISTINCT FROM 9300 THEN
    RAISE EXCEPTION 'T7 FAIL: another tournament paid to the same account is still listed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM list_admin_payout_candidates() WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'T7 FAIL: an admin can still send it by hand';
  END IF;

  v_next := queue_payout(v_t, 2000, v_admin);
  PERFORM claim_payout_send(v_next);
  PERFORM pg_temp.paid(v_next, 915110);
  IF pg_temp.listed(v_t) IS DISTINCT FROM 7300 THEN
    RAISE EXCEPTION 'T7 FAIL: a paid payout starts the sweep again, got %', pg_temp.listed(v_t);
  END IF;

  FOR i IN 1..3 LOOP
    PERFORM settle_payout(queue_payout(v_other, NULL, NULL), NULL, false, NULL, NULL, 'bank_account_not_verified');
  END LOOP;
  IF pg_temp.listed(v_other) IS DISTINCT FROM 9300 THEN
    RAISE EXCEPTION 'T7 FAIL: failures before the send do not count';
  END IF;

  FOR i IN 1..3 LOOP
    PERFORM pg_temp.failed(queue_payout(v_other, NULL, NULL), 915120 + i, 10 - i);
  END LOOP;
  IF pg_temp.listed(v_other) IS NOT NULL THEN
    RAISE EXCEPTION 'T7 FAIL: the second tournament stops at its own third failure';
  END IF;
  PERFORM set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'Org', '514100009152', v_admin);
  UPDATE organization_bank_accounts SET status = 'verified', gateway_bank_account_id = 991502, checked_at = now()
    WHERE organization_id = v_org AND is_active;
  IF pg_temp.listed(v_other) IS DISTINCT FROM 9300 THEN
    RAISE EXCEPTION 'T7 FAIL: a new bank account starts the sweep again';
  END IF;

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
