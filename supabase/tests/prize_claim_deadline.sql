-- =============================================================================
-- The claim cutoff for unclaimed platform-distributed prizes (#668,
-- 20261211090000_prize_claim_deadline.sql; three months since
-- 20261212090200_three_month_prize_claim.sql):
--   * prize_claim_deadline: the midnight after the same calendar date three
--     months after end_date, in the venue's timezone, month ends included
--   * enter_prize_award and review_prize_award (approve) refuse after it
--   * claim_prize_award_send refuses after it, whatever the bank account
--   * forfeit_expired_prize_awards forfeits only approved, unclaimed awards
--     past their deadline, releases their reservation into the residual, and
--     is safe to rerun
--   * prize_pool_position.forfeited_cents
--
-- A forfeit racing a claim (a late bank-details save) needs two sessions; it
-- is in supabase/tests/prize_claim_deadline_race.sql.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
--
-- Fixtures: an "old" tournament that ended on 2025-02-28 in Kuala Lumpur
-- (deadline 2025-05-29 00:00 +08, long past) and a "recent" one that ended
-- two days ago. Both are platform-distributed with a funded RM500 pool:
-- Open 1st RM300, Open 2nd RM150, Open 3rd RM50.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_tournament(
  p_org uuid, p_name text, p_start date, p_end date
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t    uuid;
  v_fund uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address, timezone,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    p_start, p_end, p_start::timestamptz - interval '1 day',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    '{"categories": [{"name": "Open", "funding": {"source": "sponsor", "funder_name": "Acme"},
       "entries": [{"place": "1st", "amount_cents": 30000},
                   {"place": "2nd", "amount_cents": 15000},
                   {"place": "3rd", "amount_cents": 5000}]}],
      "special": [], "distribution": "platform"}',
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (p_start::timestamptz - interval '1 day') - interval '1 day'), (p_start::timestamptz - interval '1 day')
  ) RETURNING id INTO v_t;

  INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_purchase_id)
    VALUES (v_t, 'Acme', 'acme@sponsor.test', 50000, 'pcd_' || v_t)
    RETURNING id INTO v_fund;
  PERFORM settle_prize_funding(v_fund, true, 50000);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.register_paid(p_player uuid, p_t uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb;
BEGIN
  v_res := create_registration_with_payment(p_player, p_t, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
END $$;

CREATE FUNCTION pg_temp.verified_bank(p_player uuid, p_number text, p_chip_id integer) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_bank uuid;
BEGIN
  PERFORM record_sensitive_data_consent(p_player, 'financial', true, '2026-11-19');
  v_bank := (set_player_bank_account(p_player, 'MBBEMYKL', 'Maybank', 'Player', p_number) ->> 'id')::uuid;
  PERFORM settle_bank_account_verification(v_bank, p_chip_id, true, NULL, 'PLAYER', true);
END $$;

CREATE FUNCTION pg_temp.approved_award(
  p_t uuid, p_org uuid, p_player uuid, p_place text, p_amount integer, p_admin uuid
) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents,
    approval, entered_by, reviewed_by, reviewed_at
  ) VALUES (
    p_t, p_org, p_player, 'Open', p_place, p_amount, 'approved', p_admin, p_admin, now()
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

DO $$
DECLARE
  v_org       uuid;
  v_admin     uuid;
  v_p         uuid[];
  v_old       uuid;
  v_recent    uuid;
  v_old_a     uuid;   -- old, approved, unclaimed: forfeited
  v_old_b     uuid;   -- old, awaiting review: left for an admin to reject
  v_recent_a  uuid;   -- recent, approved, claimed before the deadline
  v_recent_b  uuid;   -- recent, approved, unclaimed
  v_err       text;
  v_text      text;
  v_count     integer;
  v_pos       record;
  v_award     prize_awards;
  v_deadline  timestamptz;
  v_month_end uuid;
BEGIN
  INSERT INTO users (email, first_name, last_name) VALUES ('pcd-admin@test.local', 'A', 'T') RETURNING id INTO v_admin;
  WITH ins AS (
    INSERT INTO users (email, first_name, last_name)
    SELECT format('pcd-player-%s@test.local', i), 'P' || i, 'T' FROM generate_series(1, 3) i
    RETURNING id, email
  )
  SELECT array_agg(id ORDER BY email) INTO v_p FROM ins;

  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('PCD ORG', 'pcd-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now())
    RETURNING id INTO v_org;

  v_old    := pg_temp.make_tournament(v_org, 'PCD OLD', '2025-02-27', '2025-02-28');
  v_recent := pg_temp.make_tournament(v_org, 'PCD RECENT', current_date - 3, current_date - 2);
  PERFORM pg_temp.register_paid(u.p, t.id)
    FROM unnest(v_p) AS u(p), unnest(ARRAY[v_old, v_recent]) AS t(id);
  PERFORM pg_temp.verified_bank(v_p[1], '514100000101', 940101);

  -- ===== D1: the deadline ===================================================
  v_deadline := prize_claim_deadline(v_old);
  IF v_deadline IS DISTINCT FROM '2025-05-29 00:00:00+08'::timestamptz THEN
    RAISE EXCEPTION 'D1 FAIL: deadline for a tournament ending 2025-02-28 in KL is % (expected 2025-05-29 00:00 +08)', v_deadline;
  END IF;
  IF prize_claim_deadline(v_recent) IS DISTINCT FROM
     ((((current_date - 2) + interval '3 months')::date + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') THEN
    RAISE EXCEPTION 'D1 FAIL: deadline for the recent tournament is %', prize_claim_deadline(v_recent);
  END IF;
  v_month_end := pg_temp.make_tournament(v_org, 'PCD JAN', '2025-01-29', '2025-01-30');
  IF prize_claim_deadline(v_month_end) IS DISTINCT FROM '2025-05-01 00:00:00+08'::timestamptz THEN
    RAISE EXCEPTION 'D1 FAIL: a tournament ending 30 January is claimable through 30 April, got %', prize_claim_deadline(v_month_end);
  END IF;
  v_month_end := pg_temp.make_tournament(v_org, 'PCD NOV', '2025-11-29', '2025-11-30');
  IF prize_claim_deadline(v_month_end) IS DISTINCT FROM '2026-03-01 00:00:00+08'::timestamptz THEN
    RAISE EXCEPTION 'D1 FAIL: a tournament ending 30 November is claimable through the end of February, got %', prize_claim_deadline(v_month_end);
  END IF;
  RAISE NOTICE 'D1 PASS — claimable through the same date three months after end_date, venue time';

  -- ===== D2: no new award after the deadline =================================
  v_err := pg_temp.error_of(format(
    $q$SELECT enter_prize_award(%L, %L, 'Open', '1st', 30000, %L)$q$, v_old, v_p[1], v_admin));
  IF v_err IS NULL OR v_err NOT LIKE '%PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed%' THEN
    RAISE EXCEPTION 'D2 FAIL: entering an award after the deadline gave %', COALESCE(v_err, 'no error');
  END IF;
  IF enter_prize_award(v_recent, v_p[3], 'Open', '3rd', 5000, v_admin) IS NULL THEN
    RAISE EXCEPTION 'D2 FAIL: an award before the deadline could not be entered';
  END IF;
  RAISE NOTICE 'D2 PASS — enter_prize_award refuses after the deadline and works before it';

  -- ===== D3: no approval after the deadline ==================================
  INSERT INTO prize_awards (tournament_id, organization_id, user_id, category, place, amount_cents, entered_by)
    VALUES (v_old, v_org, v_p[2], 'Open', '2nd', 15000, v_admin)
    RETURNING id INTO v_old_b;
  v_err := pg_temp.error_of(format(
    $q$SELECT review_prize_award(%L, %L, 'approve', NULL)$q$, v_old_b, v_admin));
  IF v_err IS NULL OR v_err NOT LIKE '%PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed%' THEN
    RAISE EXCEPTION 'D3 FAIL: approving after the deadline gave %', COALESCE(v_err, 'no error');
  END IF;
  IF (SELECT approval FROM prize_awards WHERE id = v_old_b) <> 'pending' THEN
    RAISE EXCEPTION 'D3 FAIL: a refused approval changed the award';
  END IF;
  RAISE NOTICE 'D3 PASS — review_prize_award refuses to approve after the deadline';

  -- ===== D4: no send after the deadline ======================================
  v_old_a := pg_temp.approved_award(v_old, v_org, v_p[1], '1st', 30000, v_admin);
  v_text := claim_prize_award_send(v_old_a);
  IF v_text IS DISTINCT FROM 'claim_deadline_passed' THEN
    RAISE EXCEPTION 'D4 FAIL: claiming an expired award with a verified account gave %', COALESCE(v_text, 'a claim');
  END IF;
  SELECT * INTO v_award FROM prize_awards WHERE id = v_old_a;
  IF v_award.status <> 'pending' OR v_award.bank_account_id IS NOT NULL THEN
    RAISE EXCEPTION 'D4 FAIL: a refused claim changed the award (status %)', v_award.status;
  END IF;

  v_recent_a := pg_temp.approved_award(v_recent, v_org, v_p[1], '1st', 30000, v_admin);
  IF claim_prize_award_send(v_recent_a) IS NOT NULL THEN
    RAISE EXCEPTION 'D4 FAIL: an award before the deadline could not be claimed';
  END IF;
  RAISE NOTICE 'D4 PASS — claim_prize_award_send refuses after the deadline and claims before it';

  -- ===== D5: the daily forfeit ===============================================
  v_recent_b := pg_temp.approved_award(v_recent, v_org, v_p[2], '2nd', 15000, v_admin);

  SELECT * INTO v_pos FROM prize_pool_position(v_old);
  IF v_pos.reserved_cents <> 30000 OR v_pos.available_cents <> 20000 OR v_pos.forfeited_cents <> 0 THEN
    RAISE EXCEPTION 'D5 FAIL: before the forfeit: reserved %, available %, forfeited %',
      v_pos.reserved_cents, v_pos.available_cents, v_pos.forfeited_cents;
  END IF;

  SELECT count(*), string_agg(f.award_id::text, ',') INTO v_count, v_text
    FROM forfeit_expired_prize_awards() f;
  IF v_count <> 1 OR v_text <> v_old_a::text THEN
    RAISE EXCEPTION 'D5 FAIL: forfeited % award(s): % (expected only %)', v_count, v_text, v_old_a;
  END IF;

  SELECT * INTO v_award FROM prize_awards WHERE id = v_old_a;
  IF v_award.status <> 'failed' OR v_award.forfeited_at IS NULL OR v_award.processed_at IS NULL
     OR v_award.failure_reason NOT LIKE 'forfeited:%' THEN
    RAISE EXCEPTION 'D5 FAIL: forfeited award: status %, forfeited_at %, processed_at %, reason %',
      v_award.status, v_award.forfeited_at, v_award.processed_at, v_award.failure_reason;
  END IF;
  IF (SELECT approval FROM prize_awards WHERE id = v_old_b) <> 'pending' THEN
    RAISE EXCEPTION 'D5 FAIL: an award awaiting review was forfeited';
  END IF;
  IF (SELECT status FROM prize_awards WHERE id = v_recent_b) <> 'pending'
     OR (SELECT status FROM prize_awards WHERE id = v_recent_a) <> 'processing' THEN
    RAISE EXCEPTION 'D5 FAIL: an award before its deadline was touched';
  END IF;

  SELECT * INTO v_pos FROM prize_pool_position(v_old);
  IF v_pos.reserved_cents <> 0 OR v_pos.available_cents <> 50000 OR v_pos.forfeited_cents <> 30000
     OR v_pos.balance_cents <> 50000 THEN
    RAISE EXCEPTION 'D5 FAIL: after the forfeit: reserved %, available %, forfeited %, balance %',
      v_pos.reserved_cents, v_pos.available_cents, v_pos.forfeited_cents, v_pos.balance_cents;
  END IF;
  RAISE NOTICE 'D5 PASS — only approved, unclaimed awards past the deadline are forfeited, and their money is residual';

  -- ===== D6: rerunning forfeits nothing more =================================
  IF EXISTS (SELECT 1 FROM forfeit_expired_prize_awards()) THEN
    RAISE EXCEPTION 'D6 FAIL: a second run forfeited again';
  END IF;
  IF claim_prize_award_send(v_old_a) IS DISTINCT FROM 'not_claimable' THEN
    RAISE EXCEPTION 'D6 FAIL: a forfeited award was claimable';
  END IF;
  RAISE NOTICE 'D6 PASS — the forfeit is idempotent and a forfeited award is never claimable';

  -- ===== D7: a claimed award is never forfeited ==============================
  SELECT count(*), string_agg(f.award_id::text, ',') INTO v_count, v_text
    FROM forfeit_expired_prize_awards(prize_claim_deadline(v_recent) + interval '1 second') f;
  IF v_count <> 1 OR v_text <> v_recent_b::text THEN
    RAISE EXCEPTION 'D7 FAIL: at the recent deadline forfeited %: % (expected only %)', v_count, v_text, v_recent_b;
  END IF;
  IF (SELECT status FROM prize_awards WHERE id = v_recent_a) <> 'processing'
     OR (SELECT forfeited_at FROM prize_awards WHERE id = v_recent_a) IS NOT NULL THEN
    RAISE EXCEPTION 'D7 FAIL: an award claimed before its deadline was forfeited';
  END IF;
  RAISE NOTICE 'D7 PASS — an award already claimed before the deadline is left to settle';

  -- ===== D8: the shape constraint ============================================
  v_err := pg_temp.error_of(format(
    $q$UPDATE prize_awards SET forfeited_at = now() WHERE id = %L$q$, v_recent_a));
  IF v_err IS NULL OR v_err NOT LIKE '23514%' THEN
    RAISE EXCEPTION 'D8 FAIL: marking a processing award forfeited gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'D8 PASS — only a failed, unsent, approved award can carry forfeited_at';

  -- ===== D9: service role only ===============================================
  SET LOCAL ROLE authenticated;
  v_err := pg_temp.error_of('SELECT * FROM forfeit_expired_prize_awards()');
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RAISE EXCEPTION 'D9 FAIL: a client could run the forfeit (%)', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'D9 PASS — clients cannot run the forfeit';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
