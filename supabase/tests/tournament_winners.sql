-- =============================================================================
-- DB regression test for tournament winners (#831):
--   * is_declared_prize: categories' places and special prizes, with or
--     without money
--   * record_tournament_winner: every refusal (not published, cancelled,
--     cancellation pending, before the last day, results final, undeclared
--     prize, a platform-distributed money prize, no confirmed registration),
--     ties, one prize per player (#901), both window boundaries
--   * remove_tournament_winner: the wrong tournament, results final, re-entry
--   * the audit trail scoping each row to the organization
--   * RLS: org members and the winner read, an outsider reads nothing, no
--     client writes or function calls
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- Prizes on every tournament: Open 1st RM300, Open 2nd a trophy (no money),
-- special "Best Junior" (no money).
-- =============================================================================

BEGIN;

-- Dates count from today at the venue, the day the functions compare against.
CREATE FUNCTION pg_temp.make_tournament(
  p_org uuid, p_name text, p_distribution text, p_end_offset integer, p_status text
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_t     uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    v_today + p_end_offset - 1, v_today + p_end_offset,
    (v_today + p_end_offset - 1)::timestamptz - interval '1 day',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    jsonb_build_object(
      'categories', jsonb_build_array(jsonb_build_object(
        'name', 'Open',
        'funding', jsonb_build_object('source', 'sponsor', 'funder_name', 'Acme'),
        'entries', jsonb_build_array(
          jsonb_build_object('place', '1st', 'amount_cents', 30000),
          jsonb_build_object('place', '2nd', 'amount_cents', 0)))),
      'special', jsonb_build_array(jsonb_build_object(
        'name', 'Best Junior', 'amount_cents', 0)),
      'distribution', p_distribution),
    100, p_status::tournament_status, CASE WHEN (p_status::tournament_status)::text <> 'draft' THEN 't-' || gen_random_uuid() END, CASE WHEN (p_status::tournament_status)::text <> 'draft' THEN ((v_today + p_end_offset - 1)::timestamptz - interval '1 day') - interval '1 day' END, CASE WHEN (p_status::tournament_status)::text <> 'draft' THEN ((v_today + p_end_offset - 1)::timestamptz - interval '1 day') END
  ) RETURNING id INTO v_t;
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

-- Runs a statement and returns the error it raised, or NULL if it didn't.
CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.record(p_t uuid, p_category text, p_place text, p_user uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.error_of(format(
    'SELECT record_tournament_winner(%L, %L, %L, %L, NULL)', p_t, p_category, p_place, p_user));
$$;

CREATE FUNCTION pg_temp.expect_refusal(p_label text, p_err text, p_code text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE 'P0001 TOURNAMENT_WINNER_NOT_ALLOWED: ' || p_code || '%' THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_code, COALESCE(p_err, 'no error');
  END IF;
END $$;

DO $$
DECLARE
  v_owner_role  integer;
  v_member_role integer;
  v_org       uuid;
  v_owner     uuid;
  v_member    uuid;
  v_p         uuid[];
  v_outsider  uuid;
  v_member_auth   uuid := gen_random_uuid();
  v_winner_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_t         uuid;   -- organizer-distributed, ended yesterday
  v_tp        uuid;   -- platform-distributed, ended yesterday
  v_today_end uuid;   -- ends today
  v_future    uuid;   -- ends tomorrow
  v_draft     uuid;
  v_cancelled uuid;
  v_cancelling uuid;
  v_last_day  uuid;   -- ended 30 days ago: still open
  v_final     uuid;   -- ended 31 days ago: final
  v_w1        uuid;
  v_w2        uuid;
  v_w_final   uuid;
  v_fund      uuid;
  v_err       text;
  v_count     integer;
  v_audit     audit_logs;
BEGIN
  SELECT id INTO v_owner_role  FROM roles WHERE name = 'owner'  AND scope = 'organization';
  SELECT id INTO v_member_role FROM roles WHERE name = 'member' AND scope = 'organization';

  INSERT INTO users (email, first_name, last_name) VALUES ('tw-owner@test.local', 'O', 'T') RETURNING id INTO v_owner;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (v_member_auth, 'tw-member@test.local', 'M', 'T') RETURNING id INTO v_member;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (v_outsider_auth, 'tw-outsider@test.local', 'X', 'T') RETURNING id INTO v_outsider;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (v_winner_auth, 'tw-player-1@test.local', 'P1', 'T');
  WITH ins AS (
    INSERT INTO users (email, first_name, last_name)
    SELECT format('tw-player-%s@test.local', i), 'P' || i, 'T' FROM generate_series(2, 5) i
    RETURNING id
  )
  SELECT count(*) INTO v_count FROM ins;
  SELECT array_agg(id ORDER BY email) INTO v_p FROM users WHERE email LIKE 'tw-player-%@test.local';

  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('TW ORG', 'tw-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now())
    RETURNING id INTO v_org;
  INSERT INTO organization_memberships (organization_id, user_id, role_id)
    VALUES (v_org, v_owner, v_owner_role), (v_org, v_member, v_member_role);

  v_t          := pg_temp.make_tournament(v_org, 'TW ORGANIZER',  'organizer', -1,  'published');
  v_tp         := pg_temp.make_tournament(v_org, 'TW PLATFORM',   'platform',  -1,  'published');
  v_today_end  := pg_temp.make_tournament(v_org, 'TW TODAY',      'organizer', 0,   'published');
  v_future     := pg_temp.make_tournament(v_org, 'TW FUTURE',     'organizer', 1,   'published');
  v_draft      := pg_temp.make_tournament(v_org, 'TW DRAFT',      'organizer', -1,  'draft');
  v_cancelled  := pg_temp.make_tournament(v_org, 'TW CANCELLED',  'organizer', -1,  'published');
  v_cancelling := pg_temp.make_tournament(v_org, 'TW CANCELLING', 'organizer', -1,  'published');
  v_last_day   := pg_temp.make_tournament(v_org, 'TW LAST DAY',   'organizer', -30, 'published');
  v_final      := pg_temp.make_tournament(v_org, 'TW FINAL',      'organizer', -31, 'published');

  -- P1..P3 and P5 play everywhere they need to; P4 only starts a checkout on v_t.
  PERFORM pg_temp.register_paid(v_p[1], v_t);
  PERFORM pg_temp.register_paid(v_p[2], v_t);
  PERFORM pg_temp.register_paid(v_p[3], v_t);
  PERFORM pg_temp.register_paid(v_p[5], v_t);
  PERFORM create_registration_with_payment(v_p[4], v_t, 'standard', 10000);
  -- The platform pool must be funded before anyone can register.
  INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_purchase_id, created_by)
    VALUES (v_tp, 'Acme', 'acme@sponsor.test', 30000, 'tw_purchase', v_owner) RETURNING id INTO v_fund;
  PERFORM settle_prize_funding(v_fund, true, 30000, NULL);
  PERFORM pg_temp.register_paid(v_p[1], v_tp);
  PERFORM pg_temp.register_paid(v_p[2], v_tp);
  PERFORM pg_temp.register_paid(v_p[1], v_today_end);
  PERFORM pg_temp.register_paid(v_p[1], v_future);
  PERFORM pg_temp.register_paid(v_p[1], v_cancelled);
  PERFORM pg_temp.register_paid(v_p[1], v_cancelling);
  PERFORM pg_temp.register_paid(v_p[1], v_last_day);
  PERFORM pg_temp.register_paid(v_p[1], v_final);

  UPDATE tournaments SET status = 'cancelled' WHERE id = v_cancelled;
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_cancelling, v_owner, 'Venue flooded');

  -- ===== D1: is_declared_prize =============================================
  IF NOT is_declared_prize((SELECT prizes FROM tournaments WHERE id = v_t), 'Open', '1st')
     OR NOT is_declared_prize((SELECT prizes FROM tournaments WHERE id = v_t), ' Open ', ' 2nd ')
     OR NOT is_declared_prize((SELECT prizes FROM tournaments WHERE id = v_t), 'Best Junior', NULL)
     OR is_declared_prize((SELECT prizes FROM tournaments WHERE id = v_t), 'Open', '3rd')
     OR is_declared_prize((SELECT prizes FROM tournaments WHERE id = v_t), 'Open', NULL)
     OR is_declared_prize((SELECT prizes FROM tournaments WHERE id = v_t), 'Best Junior', '1st')
     OR is_declared_prize(NULL, 'Open', '1st')
     OR is_declared_prize('{"categories": "x", "special": 3}', 'Open', '1st') THEN
    RAISE EXCEPTION 'D1 FAIL: is_declared_prize matched wrongly';
  END IF;
  RAISE NOTICE 'D1 PASS — declared prizes match with or without money';

  -- ===== R1: recording, ties and duplicates ================================
  v_w1 := record_tournament_winner(v_t, 'Open', '1st', v_p[1], v_owner);
  -- A tie on the money prize the organizer pays, then the no-money ones.
  PERFORM record_tournament_winner(v_t, ' Open ', ' 1st ', v_p[2], v_owner);
  v_w2 := record_tournament_winner(v_t, 'Open', '2nd', v_p[3], v_owner);
  PERFORM record_tournament_winner(v_t, 'Best Junior', '', v_p[5], v_owner);

  SELECT count(*) INTO v_count FROM tournament_winners WHERE tournament_id = v_t;
  IF v_count <> 4 THEN
    RAISE EXCEPTION 'R1 FAIL: expected 4 winners, found %', v_count;
  END IF;
  IF (SELECT place FROM tournament_winners WHERE tournament_id = v_t AND category = 'Best Junior') IS NOT NULL
     OR (SELECT count(*) FROM tournament_winners WHERE tournament_id = v_t AND category = 'Open' AND place = '1st') <> 2
     OR (SELECT entered_by FROM tournament_winners WHERE id = v_w1) <> v_owner THEN
    RAISE EXCEPTION 'R1 FAIL: rows not stored trimmed, with place NULL for a special prize';
  END IF;

  v_err := pg_temp.record(v_t, 'Open', '1st', v_p[1]);
  IF v_err IS NULL OR v_err NOT LIKE '23505%' THEN
    RAISE EXCEPTION 'R1 FAIL: the same player on the same prize gave %', COALESCE(v_err, 'no error');
  END IF;
  -- Prizes are not cumulative (#901): another place, or a special prize.
  v_err := pg_temp.record(v_t, 'Open', '2nd', v_p[1]);
  IF v_err IS NULL OR v_err NOT LIKE '23505%' THEN
    RAISE EXCEPTION 'R1 FAIL: a second place for one player gave %', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.record(v_t, 'Best Junior', NULL, v_p[3]);
  IF v_err IS NULL OR v_err NOT LIKE '23505%' THEN
    RAISE EXCEPTION 'R1 FAIL: a special prize on top of a place gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'R1 PASS — winners recorded with ties; a second prize for one player is refused';

  -- ===== R2: what is refused ===============================================
  PERFORM pg_temp.expect_refusal('R2 undeclared place', pg_temp.record(v_t, 'Open', '3rd', v_p[1]), 'prize_not_declared');
  PERFORM pg_temp.expect_refusal('R2 special with a place', pg_temp.record(v_t, 'Best Junior', '1st', v_p[1]), 'prize_not_declared');
  PERFORM pg_temp.expect_refusal('R2 pending registration', pg_temp.record(v_t, 'Open', '2nd', v_p[4]), 'winner_not_registered');
  PERFORM pg_temp.expect_refusal('R2 not registered', pg_temp.record(v_t, 'Open', '2nd', v_outsider), 'winner_not_registered');
  PERFORM pg_temp.expect_refusal('R2 future', pg_temp.record(v_future, 'Open', '2nd', v_p[1]), 'tournament_not_finished');
  PERFORM pg_temp.expect_refusal('R2 draft', pg_temp.record(v_draft, 'Open', '2nd', v_p[1]), 'tournament_not_published');
  PERFORM pg_temp.expect_refusal('R2 cancelled', pg_temp.record(v_cancelled, 'Open', '2nd', v_p[1]), 'tournament_cancelled');
  PERFORM pg_temp.expect_refusal('R2 cancelling', pg_temp.record(v_cancelling, 'Open', '2nd', v_p[1]), 'cancellation_pending');
  PERFORM pg_temp.expect_refusal('R2 final', pg_temp.record(v_final, 'Open', '2nd', v_p[1]), 'results_final');

  v_err := pg_temp.record(gen_random_uuid(), 'Open', '1st', v_p[1]);
  IF v_err IS NULL OR v_err NOT LIKE 'P0002%' THEN
    RAISE EXCEPTION 'R2 FAIL: a missing tournament gave %', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.record(v_t, '  ', '1st', v_p[1]);
  IF v_err IS NULL OR v_err NOT LIKE '22023%' THEN
    RAISE EXCEPTION 'R2 FAIL: a blank category gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'R2 PASS — unpublished, cancelled, cancelling, unfinished, final, undeclared and unregistered are refused';

  -- ===== R3: the window's boundaries =======================================
  PERFORM record_tournament_winner(v_today_end, 'Open', '2nd', v_p[1], NULL);
  v_w_final := record_tournament_winner(v_last_day, 'Open', '2nd', v_p[1], NULL);
  RAISE NOTICE 'R3 PASS — open from the last day of play to 30 days after it';

  -- ===== P1: platform-distributed prizes ===================================
  PERFORM pg_temp.expect_refusal('P1 money prize', pg_temp.record(v_tp, 'Open', '1st', v_p[1]), 'prize_paid_by_platform');
  PERFORM record_tournament_winner(v_tp, 'Open', '2nd', v_p[1], NULL);
  PERFORM record_tournament_winner(v_tp, 'Best Junior', NULL, v_p[2], NULL);
  RAISE NOTICE 'P1 PASS — a platform money prize goes through enter_prize_award; its trophies are recorded here';

  -- ===== X1: corrections ===================================================
  v_err := pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L)', v_tp, v_w2));
  IF v_err IS NULL OR v_err NOT LIKE 'P0002%' THEN
    RAISE EXCEPTION 'X1 FAIL: removing another tournament''s winner gave %', COALESCE(v_err, 'no error');
  END IF;
  PERFORM remove_tournament_winner(v_t, v_w2);
  IF EXISTS (SELECT 1 FROM tournament_winners WHERE id = v_w2) THEN
    RAISE EXCEPTION 'X1 FAIL: the winner was not removed';
  END IF;
  PERFORM record_tournament_winner(v_t, 'Open', '2nd', v_p[3], v_owner);
  v_err := pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L)', v_t, v_w2));
  IF v_err IS NULL OR v_err NOT LIKE 'P0002%' THEN
    RAISE EXCEPTION 'X1 FAIL: removing twice gave %', COALESCE(v_err, 'no error');
  END IF;

  -- The last open day still allows a correction; a day later it is final. The
  -- final tournament's row is written directly, as the function would refuse it.
  PERFORM remove_tournament_winner(v_last_day, v_w_final);
  INSERT INTO tournament_winners (tournament_id, category, place, user_id)
    VALUES (v_final, 'Open', '2nd', v_p[1]) RETURNING id INTO v_w_final;
  PERFORM pg_temp.expect_refusal('X1 final removal',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L)', v_final, v_w_final)),
    'results_final');
  RAISE NOTICE 'X1 PASS — a result is removed and re-entered until the results are final';

  -- ===== A1: the audit trail ===============================================
  SELECT * INTO v_audit FROM audit_logs
    WHERE table_name = 'tournament_winners' AND record_id = v_w2::text AND action = 'DELETE';
  IF NOT FOUND OR v_audit.organization_id IS DISTINCT FROM v_org
     OR (v_audit.old_data ->> 'user_id')::uuid <> v_p[3] THEN
    RAISE EXCEPTION 'A1 FAIL: the removal was not audited against the organization';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'tournament_winners' AND record_id = v_w1::text
      AND action = 'INSERT' AND organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'A1 FAIL: the entry was not audited against the organization';
  END IF;
  RAISE NOTICE 'A1 PASS — entries and removals are audited under the organization';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM tournament_winners WHERE tournament_id = v_t;
  IF v_count <> 4 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an org member saw % of 4 winners', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_winner_auth, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM tournament_winners;
  IF v_count <> 4 OR EXISTS (SELECT 1 FROM tournament_winners WHERE user_id <> v_p[1]) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: the winner saw % rows (expected their own 4)', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM tournament_winners;
  IF v_count <> 0 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider saw % winners', v_count;
  END IF;

  v_err := pg_temp.error_of(format(
    $q$INSERT INTO tournament_winners (tournament_id, category, place, user_id) VALUES (%L, 'Open', '3rd', %L)$q$,
    v_t, v_outsider));
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a client insert gave %', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.error_of(format('SELECT record_tournament_winner(%L, %L, %L, %L, NULL)', v_t, 'Open', '2nd', v_outsider));
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a client call to record_tournament_winner gave %', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L)', v_t, v_w1));
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a client call to remove_tournament_winner gave %', COALESCE(v_err, 'no error');
  END IF;

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — org members and winners read, outsiders read nothing, clients write nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
