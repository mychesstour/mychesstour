-- =============================================================================
-- Regression test: registration is paused while a cancellation request waits
-- (#1186).
--
--   P1  a paid and a free entry are refused (REGISTRATION_PAUSED) while a
--       cancellation request is pending, and accepted once it is rejected
--   P2  a payment started before the request still confirms the entry, and is
--       refunded when the request is approved
--   P3  registration that closed in the meantime stays closed after a rejection;
--       registration_closed_at never changes
--   P4  a pending request for new dates pauses nothing
--   P5  registration_paused tells everyone whether registration is paused; the
--       requests themselves stay private
--
-- HOW TO RUN: as the other suites. Runs inside a transaction that ROLLBACKs. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED".
-- =============================================================================

BEGIN;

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
    'published', 'rp-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', p_fee);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.enter(p_user uuid, p_t uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT start_checkout(p_user, p_t,
    jsonb_build_array(jsonb_build_object('player_id', test.player_of(p_user), 'entry_fee_id', 1)));
$$;

CREATE FUNCTION pg_temp.refused(p_user uuid, p_t uuid) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.enter(p_user, p_t);
  RETURN 'accepted';
EXCEPTION WHEN raise_exception THEN
  RETURN split_part(SQLERRM, ':', 1);
END $$;

CREATE FUNCTION pg_temp.ask_to_cancel(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_cancellation_requests (tournament_id, reason)
  VALUES (p_t, 'Venue lost') RETURNING id;
$$;

DO $$
DECLARE
  v_org    uuid := test.organization('PAUSE ORG');
  v_admin  uuid := test.admin();
  v_first  uuid := test.account('pause-first@test.local', 'Fay', 'First');
  v_second uuid := test.account('pause-second@test.local', 'Sam', 'Second');
  v_t      uuid;
  v_fee    integer;
  v_req    integer;
  v_res    jsonb;
  v_text   text;
  v_bool   boolean;
  v_count  integer;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== P1: refused while pending, accepted after a rejection ===============
  FOREACH v_fee IN ARRAY ARRAY[5000, 0] LOOP
    v_t := pg_temp.tournament(v_org, 'PAUSE ' || v_fee, v_fee);
    v_req := pg_temp.ask_to_cancel(v_t);
    v_text := pg_temp.refused(v_first, v_t);
    IF v_text <> 'REGISTRATION_PAUSED' THEN
      RAISE EXCEPTION 'P1 FAIL: an entry of % sen got %', v_fee, v_text;
    END IF;
    PERFORM review_tournament_cancellation(v_req, v_admin, 'reject', 'Move it instead');
    v_text := pg_temp.refused(v_first, v_t);
    IF v_text <> 'accepted' THEN
      RAISE EXCEPTION 'P1 FAIL: after the rejection an entry of % sen got %', v_fee, v_text;
    END IF;
  END LOOP;
  RAISE NOTICE 'P1 PASS — paid and free entries wait for the review';

  -- ===== P2: a payment already started ========================================
  v_t := pg_temp.tournament(v_org, 'PAUSE STARTED', 5000);
  v_res := pg_temp.enter(v_first, v_t);
  v_req := pg_temp.ask_to_cancel(v_t);
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, 5000, 'fpx_b2c');
  IF (SELECT status FROM registrations WHERE tournament_id = v_t) <> 'confirmed' THEN
    RAISE EXCEPTION 'P2 FAIL: the payment didn''t confirm the entry';
  END IF;
  PERFORM review_tournament_cancellation(v_req, v_admin, 'approve', NULL);
  SELECT count(*) INTO v_count FROM refunds f JOIN registrations r ON r.id = f.registration_id
    WHERE r.tournament_id = v_t AND f.reason = 'tournament_cancelled';
  IF v_count <> 1 THEN RAISE EXCEPTION 'P2 FAIL: % refunds', v_count; END IF;
  RAISE NOTICE 'P2 PASS — a payment already started counts, and is refunded with the others';

  -- ===== P3: closed meanwhile ==================================================
  v_t := pg_temp.tournament(v_org, 'PAUSE CLOSED', 5000);
  UPDATE tournaments SET registration_closed_at = now() WHERE id = v_t;
  v_req := pg_temp.ask_to_cancel(v_t);
  PERFORM review_tournament_cancellation(v_req, v_admin, 'reject', 'Move it instead');
  v_text := pg_temp.refused(v_first, v_t);
  IF v_text <> 'TOURNAMENT_NOT_OPEN'
     OR (SELECT registration_closed_at FROM tournaments WHERE id = v_t) <> now() THEN
    RAISE EXCEPTION 'P3 FAIL: %', v_text;
  END IF;
  RAISE NOTICE 'P3 PASS — a rejection doesn''t reopen registration that closed';

  -- ===== P4: new dates ===========================================================
  v_t := pg_temp.tournament(v_org, 'PAUSE DATES', 5000);
  INSERT INTO tournament_reschedule_requests
    (tournament_id, old_start_date, old_end_date, new_start_date, new_end_date, reason)
    VALUES (v_t, current_date + 30, current_date + 31, current_date + 40, current_date + 41, 'Venue busy');
  v_text := pg_temp.refused(v_second, v_t);
  IF v_text <> 'accepted' THEN RAISE EXCEPTION 'P4 FAIL: %', v_text; END IF;
  RAISE NOTICE 'P4 PASS — a request for new dates pauses nothing';

  -- ===== P5: what a visitor sees ===================================================
  v_t := pg_temp.tournament(v_org, 'PAUSE PUBLIC', 5000);
  PERFORM set_config('request.jwt.claims', '{}', true);
  SET LOCAL ROLE anon;
  SELECT registration_paused(t) INTO v_bool FROM tournaments t WHERE t.id = v_t;
  RESET ROLE;
  IF v_bool IS DISTINCT FROM false THEN RAISE EXCEPTION 'P5 FAIL: paused with no request'; END IF;
  v_req := pg_temp.ask_to_cancel(v_t);
  SET LOCAL ROLE anon;
  SELECT registration_paused(t) INTO v_bool FROM tournaments t WHERE t.id = v_t;
  SELECT count(*) INTO v_count FROM tournament_cancellation_requests;
  RESET ROLE;
  IF v_bool IS DISTINCT FROM true OR v_count <> 0 THEN
    RAISE EXCEPTION 'P5 FAIL: paused %, % requests visible', v_bool, v_count;
  END IF;
  RAISE NOTICE 'P5 PASS — a visitor sees the pause and not the request';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
