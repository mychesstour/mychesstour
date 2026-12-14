-- =============================================================================
-- Automatic payout top-ups (#915, 006_payment_functions.sql):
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
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.add_paid_registration(p_t uuid, p_org uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_player  uuid;
  v_reg     uuid;
  v_pay     uuid;
  v_attempt uuid;
BEGIN
  INSERT INTO users (email, first_name, last_name)
    VALUES ('topup-' || gen_random_uuid() || '@test.local', 'T', 'U') RETURNING id INTO v_player;
  INSERT INTO registrations (user_id, tournament_id, fee_tier, status, confirmed_at)
    VALUES (v_player, p_t, 'standard', 'confirmed', now()) RETURNING id INTO v_reg;
  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
    VALUES (p_t, v_player, 10000, now() + interval '10 minutes') RETURNING id INTO v_attempt;
  INSERT INTO payments (
    type, tournament_id, registration_id, user_id, organization_id,
    gross_amount_cents, platform_fee_cents, net_amount_cents,
    status, paid_at, checkout_attempt_id, fee_tier
  ) VALUES (
    'registration', p_t, v_reg, v_player, p_org, 10000, 800, 9200, 'paid', now(), v_attempt, 'standard'
  ) RETURNING id INTO v_pay;
  UPDATE registrations SET current_payment_id = v_pay WHERE id = v_reg;
  RETURN v_reg;
END $$;

CREATE FUNCTION pg_temp.ended_tournament(p_org uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address, timezone,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'TOPUP T', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    current_date - 11, current_date - 10, (current_date - 12)::timestamptz,
    'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 12)::timestamptz) - interval '1 day'), ((current_date - 12)::timestamptz)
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
  v_first uuid;
  v_next  uuid;
  v_err   text;
  v_count integer;
BEGIN
  INSERT INTO users (email, first_name, last_name) VALUES ('topup-admin@test.local', 'A', 'T') RETURNING id INTO v_admin;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('TOPUP ORG', 'topup-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now())
    RETURNING id INTO v_org;
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number, status, chip_bank_account_id, verified_at)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Org', '514100009151', 'verified', 991501, now());

  -- ===== T1: a partial admin payout, then the rest ===========================
  v_t := pg_temp.ended_tournament(v_org);
  v_first := queue_payout(v_t, 'automatic', 4000, v_admin);
  PERFORM pg_temp.paid(v_first, 915001);
  IF pg_temp.listed(v_t) IS DISTINCT FROM 5200 THEN
    RAISE EXCEPTION 'T1 FAIL: the sweep lists the rest, got %', pg_temp.listed(v_t);
  END IF;
  v_next := queue_payout(v_t, 'automatic', NULL, NULL);
  IF v_next IS NULL OR (SELECT amount_cents FROM payouts WHERE id = v_next) <> 5200 THEN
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
  PERFORM pg_temp.paid(queue_payout(v_t, 'automatic', 8500, v_admin), 915003);
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T2 FAIL: a 700-sen remainder is not listed';
  END IF;
  v_err := pg_temp.error_of(format('SELECT queue_payout(%L, ''automatic'', NULL, NULL)', v_t));
  IF v_err NOT LIKE 'PAYOUT_BELOW_MINIMUM: 700 cents%' THEN
    RAISE EXCEPTION 'T2 FAIL: queue_payout refuses it, got %', v_err;
  END IF;

  -- ===== T3: a late registration after a full payout =========================
  v_t := pg_temp.ended_tournament(v_org);
  PERFORM pg_temp.paid(queue_payout(v_t, 'automatic', NULL, NULL), 915004);
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T3 FAIL: nothing is left after the full payout';
  END IF;
  PERFORM pg_temp.add_paid_registration(v_t, v_org);
  IF pg_temp.listed(v_t) IS DISTINCT FROM 9200 THEN
    RAISE EXCEPTION 'T3 FAIL: the late registration is listed, got %', pg_temp.listed(v_t);
  END IF;
  v_next := queue_payout(v_t, 'automatic', NULL, NULL);
  IF v_next IS NULL OR (SELECT amount_cents FROM payouts WHERE id = v_next) <> 9200 THEN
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
  PERFORM pg_temp.paid(queue_payout(v_t, 'automatic', 3000, v_admin), 915006);
  v_next := queue_payout(v_t, 'automatic', 2000, v_admin);
  IF v_next IS NULL THEN
    RAISE EXCEPTION 'T5 FAIL: a top-up queues beside a paid payout';
  END IF;
  IF queue_payout(v_t, 'automatic', 1000, v_admin) IS NOT NULL THEN
    RAISE EXCEPTION 'T5 FAIL: a second payout in progress was queued';
  END IF;
  IF pg_temp.listed(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'T5 FAIL: a tournament with a payout in progress is not listed';
  END IF;
  BEGIN
    INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, amount_cents, approval)
      VALUES (v_t, v_org, v_org, 'automatic', 1000, 'approved');
    RAISE EXCEPTION 'T5 FAIL: the index let a second payout in progress in';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- ===== T6: the admin's candidates ==========================================
  IF EXISTS (SELECT 1 FROM list_admin_payout_candidates() WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'T6 FAIL: a payout in progress hides the tournament from the candidates';
  END IF;
  PERFORM pg_temp.paid(v_next, 915007);
  IF (SELECT available_cents FROM list_admin_payout_candidates() WHERE tournament_id = v_t) IS DISTINCT FROM 4200 THEN
    RAISE EXCEPTION 'T6 FAIL: the rest is a candidate again';
  END IF;

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
