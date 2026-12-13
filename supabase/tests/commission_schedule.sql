-- =============================================================================
-- DB regression test for the commission schedule (#856,
-- 20261207090100_commission_schedule.sql):
--   S1  only platform admins can schedule or cancel a change, and clients
--       can't call either function at all
--   S2  an increase less than 28 days out is refused
--   S3  an increase 28 or more days out is accepted, from now on only
--   S4  one pending change at a time: another is refused until it's cancelled
--   S5  a pending change can be cancelled, once
--   S6  a reduction effective now is accepted; one dated in the past takes
--       effect now; a change in effect can't be cancelled
--   S7  bad rates and no-op changes are refused
--   S8  an increase is measured against the rate in effect now
--   S9  a draft has no rate; publishing fixes it, pending_funding included
--   S10 a tournament published before a change's effective date keeps the old
--       rate, and one published after it gets the new rate
--   S11 a published tournament with no registrations keeps its rate when the
--       rate changes, and its rate can't be edited
--   S12 a row inserted already published takes the schedule's rate, whatever
--       it was given
--
-- The schedule is emptied and reseeded with 8% at the start, inside the
-- transaction, so the test doesn't depend on what the database already holds.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it
-- persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.new_tournament(p_org uuid, p_name text, p_status tournament_status)
RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}', 100, p_status, CASE WHEN (p_status)::text <> 'draft' THEN 't-' || gen_random_uuid() END, CASE WHEN (p_status)::text <> 'draft' THEN (now() + interval '20 days') - interval '1 day' END, CASE WHEN (p_status)::text <> 'draft' THEN (now() + interval '20 days') END
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.expect_error(p_sql text, p_like text, p_label text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_like THEN
      RAISE EXCEPTION '% FAIL: expected an error like "%", got: %', p_label, p_like, SQLERRM;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION '% FAIL: expected an error like "%", but the statement succeeded', p_label, p_like;
END;
$$;

DO $$
DECLARE
  v_admin       uuid;
  v_player      uuid;
  v_admin_role  integer;
  v_org         uuid;
  v_change      commission_rates;
  v_reduction   commission_rates;
  v_t_draft     uuid;
  v_t_funding   uuid;
  v_t_before    uuid;
  v_t_after     uuid;
  v_t_inserted  uuid;
  v_state       text;
BEGIN
  DELETE FROM commission_rates;
  INSERT INTO commission_rates (rate, effective_at) VALUES (8, now() - interval '1 year');

  INSERT INTO users (email, first_name, last_name) VALUES ('commission-admin@test.local', 'Admin', 'T') RETURNING id INTO v_admin;
  INSERT INTO users (email, first_name, last_name) VALUES ('commission-player@test.local', 'Player', 'T') RETURNING id INTO v_player;
  SELECT id INTO v_admin_role FROM roles WHERE name = 'platform_admin';
  INSERT INTO user_global_roles (user_id, role_id) VALUES (v_admin, v_admin_role);
  INSERT INTO organizations (name, entity_type) VALUES ('COMMISSION SCHEDULE ORG', 'individual') RETURNING id INTO v_org;

  -- ===== S1: platform admins only ===========================================
  BEGIN
    PERFORM schedule_commission_change(5, now(), v_player);
    RAISE EXCEPTION 'S1 FAIL: a non-admin scheduled a change';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'COMMISSION_FORBIDDEN%' THEN
      RAISE EXCEPTION 'S1 FAIL: unexpected error: %', SQLERRM;
    END IF;
  END;
  BEGIN
    PERFORM schedule_commission_change(5, now(), NULL);
    RAISE EXCEPTION 'S1 FAIL: a change with no admin was scheduled';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  FOREACH v_state IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_state);
      PERFORM schedule_commission_change(5, now(), v_admin);
      RAISE EXCEPTION 'S1 FAIL: % could call schedule_commission_change', v_state;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_state);
      PERFORM cancel_commission_change(gen_random_uuid(), v_admin);
      RAISE EXCEPTION 'S1 FAIL: % could call cancel_commission_change', v_state;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    RESET ROLE;
  END LOOP;
  IF (SELECT count(*) FROM commission_rates) <> 1 THEN
    RAISE EXCEPTION 'S1 FAIL: a refused call still wrote to the schedule';
  END IF;
  RAISE NOTICE 'S1 PASS — non-admins and client roles cannot schedule or cancel (cancel by a non-admin: S4)';

  -- ===== S2: an increase under 28 days out is refused =======================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(9, now() + interval ''27 days'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S2 (27 days)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(9, now() + interval ''28 days'' - interval ''1 second'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S2 (a second short of 28 days)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(9, NULL, %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S2 (immediately)');
  RAISE NOTICE 'S2 PASS — an increase less than 28 days out is refused';

  -- ===== S3: an increase 28 days out is accepted ============================
  v_change := schedule_commission_change(9, now() + interval '28 days', v_admin);
  IF v_change.rate <> 9 OR v_change.effective_at <> now() + interval '28 days'
     OR v_change.created_by IS DISTINCT FROM v_admin OR v_change.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'S3 FAIL: unexpected row %', row_to_json(v_change);
  END IF;
  IF commission_rate_at(now()) <> 8
     OR commission_rate_at(now() + interval '28 days' - interval '1 second') <> 8
     OR commission_rate_at(now() + interval '28 days') <> 9 THEN
    RAISE EXCEPTION 'S3 FAIL: rate now % / just before % / at %',
      commission_rate_at(now()),
      commission_rate_at(now() + interval '28 days' - interval '1 second'),
      commission_rate_at(now() + interval '28 days');
  END IF;
  RAISE NOTICE 'S3 PASS — an increase 28 days out is accepted and applies from its effective date';

  -- ===== S4: one pending change at a time ===================================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(7, now(), %L)', v_admin),
    'COMMISSION_CHANGE_PENDING%', 'S4 (a reduction)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(10, now() + interval ''60 days'', %L)', v_admin),
    'COMMISSION_CHANGE_PENDING%', 'S4 (a later increase)');
  BEGIN
    PERFORM cancel_commission_change(v_change.id, v_player);
    RAISE EXCEPTION 'S4 FAIL: a non-admin cancelled a change';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE 'COMMISSION_FORBIDDEN%' THEN
      RAISE EXCEPTION 'S4 FAIL: unexpected error: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'S4 PASS — a second change is refused while one is pending, and only an admin may cancel it';

  -- ===== S5: cancel the pending change ======================================
  v_change := cancel_commission_change(v_change.id, v_admin);
  IF v_change.cancelled_at IS NULL OR v_change.cancelled_by IS DISTINCT FROM v_admin THEN
    RAISE EXCEPTION 'S5 FAIL: cancellation not recorded: %', row_to_json(v_change);
  END IF;
  IF commission_rate_at(now() + interval '29 days') <> 8 THEN
    RAISE EXCEPTION 'S5 FAIL: the cancelled increase still applies (% in 29 days)',
      commission_rate_at(now() + interval '29 days');
  END IF;
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(%L, %L)', v_change.id, v_admin),
    'COMMISSION_CHANGE_ALREADY_CANCELLED%', 'S5 (twice)');
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(%L, %L)', gen_random_uuid(), v_admin),
    'commission change % not found', 'S5 (unknown id)');
  RAISE NOTICE 'S5 PASS — a pending change can be cancelled once, and then never applies';

  -- ===== S6: reductions take effect at any time =============================
  v_reduction := schedule_commission_change(7.5, now(), v_admin);
  IF v_reduction.effective_at <> now() OR commission_rate_at(now()) <> 7.5 THEN
    RAISE EXCEPTION 'S6 FAIL: a reduction effective now gave % at %',
      commission_rate_at(now()), v_reduction.effective_at;
  END IF;
  -- Today at 00:00 Malaysia time is in the past by the time it's submitted.
  v_reduction := schedule_commission_change(7, now() - interval '1 day', v_admin);
  IF v_reduction.effective_at <> now() OR commission_rate_at(now()) <> 7 THEN
    RAISE EXCEPTION 'S6 FAIL: a back-dated reduction is effective at % with % now (expected now, 7)',
      v_reduction.effective_at, commission_rate_at(now());
  END IF;
  IF commission_rate_at(now() - interval '1 second') <> 8 THEN
    RAISE EXCEPTION 'S6 FAIL: a back-dated reduction rewrote the past (% a second ago)',
      commission_rate_at(now() - interval '1 second');
  END IF;
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(%L, %L)', v_reduction.id, v_admin),
    'COMMISSION_CHANGE_IN_EFFECT%', 'S6 (cancel in effect)');
  RAISE NOTICE 'S6 PASS — reductions apply immediately, a past date means now, and an applied change cannot be cancelled';

  -- ===== S7: bad rates and no-op changes ====================================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(7, NULL, %L)', v_admin),
    'COMMISSION_RATE_UNCHANGED%', 'S7 (unchanged)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(6.125, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (3 decimals)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(-1, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (negative)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(100.01, now() + interval ''60 days'', %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (over 100)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(NULL, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (null)');
  RAISE NOTICE 'S7 PASS — rates outside 0-100, with 3 decimals, or already in effect are refused';

  -- ===== S8: "increase" means above the rate in effect now ==================
  -- 7.5 was the rate a moment ago, but the rate now is 7.
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(7.5, now() + interval ''10 days'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S8');
  RAISE NOTICE 'S8 PASS — an increase is measured against the rate in effect now';

  -- ===== S9: drafts have no rate; publishing fixes it =======================
  v_t_draft := pg_temp.new_tournament(v_org, 'SCHEDULE DRAFT', 'draft');
  UPDATE tournaments SET commission_rate = 3 WHERE id = v_t_draft;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t_draft) IS NOT NULL THEN
    RAISE EXCEPTION 'S9 FAIL: a draft holds a commission_rate of %',
      (SELECT commission_rate FROM tournaments WHERE id = v_t_draft);
  END IF;
  UPDATE tournaments
    SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
        registration_closed_at = registration_deadline
    WHERE id = v_t_draft;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t_draft) IS DISTINCT FROM 7 THEN
    RAISE EXCEPTION 'S9 FAIL: published at % (expected 7)',
      (SELECT commission_rate FROM tournaments WHERE id = v_t_draft);
  END IF;
  v_t_funding := pg_temp.new_tournament(v_org, 'SCHEDULE FUNDING', 'draft');
  UPDATE tournaments
    SET status = 'pending_funding', slug = 't-' || gen_random_uuid(), published_at = now(),
        registration_closed_at = registration_deadline
    WHERE id = v_t_funding;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t_funding) IS DISTINCT FROM 7 THEN
    RAISE EXCEPTION 'S9 FAIL: pending_funding at % (expected 7)',
      (SELECT commission_rate FROM tournaments WHERE id = v_t_funding);
  END IF;
  RAISE NOTICE 'S9 PASS — a draft has no rate, and publishing (pending_funding too) fixes the one in effect';

  -- ===== S10: before vs after a change's effective date =====================
  v_change := schedule_commission_change(9, now() + interval '30 days', v_admin);
  v_t_before := pg_temp.new_tournament(v_org, 'SCHEDULE BEFORE', 'draft');
  UPDATE tournaments
    SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
        registration_closed_at = registration_deadline
    WHERE id = v_t_before;
  -- now() can't move inside one transaction, so the 30 days pass by bringing
  -- the change's effective date forward to now instead. It was made after the
  -- S6 reductions, so it is the one in effect.
  UPDATE commission_rates SET effective_at = now() WHERE id = v_change.id;
  v_t_after := pg_temp.new_tournament(v_org, 'SCHEDULE AFTER', 'draft');
  UPDATE tournaments
    SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
        registration_closed_at = registration_deadline
    WHERE id = v_t_after;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t_before) <> 7
     OR (SELECT commission_rate FROM tournaments WHERE id = v_t_after) <> 9 THEN
    RAISE EXCEPTION 'S10 FAIL: published before % / after % (expected 7 / 9)',
      (SELECT commission_rate FROM tournaments WHERE id = v_t_before),
      (SELECT commission_rate FROM tournaments WHERE id = v_t_after);
  END IF;
  RAISE NOTICE 'S10 PASS — published before the change keeps 7%%, published after it pays 9%%';

  -- ===== S11: a published tournament with no registrations keeps its rate ===
  IF EXISTS (SELECT 1 FROM registrations WHERE tournament_id IN (v_t_draft, v_t_before)) THEN
    RAISE EXCEPTION 'S11 FAIL: fixture has registrations';
  END IF;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t_draft) <> 7 THEN
    RAISE EXCEPTION 'S11 FAIL: the rate change moved an unregistered tournament to %',
      (SELECT commission_rate FROM tournaments WHERE id = v_t_draft);
  END IF;
  PERFORM pg_temp.expect_error(
    format('UPDATE tournaments SET commission_rate = 9 WHERE id = %L', v_t_draft),
    'COMMISSION_RATE_FIXED%', 'S11 (edit)');
  PERFORM pg_temp.expect_error(
    format('UPDATE tournaments SET commission_rate = NULL WHERE id = %L', v_t_draft),
    'COMMISSION_RATE_FIXED%', 'S11 (clear)');
  UPDATE tournaments SET commission_rate = 7, description = 'unchanged rate re-saved' WHERE id = v_t_draft;
  RAISE NOTICE 'S11 PASS — a published tournament with no registrations keeps its rate, which cannot be edited';

  -- ===== S12: inserted already published ====================================
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, commission_rate, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SCHEDULE INSERTED', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}', 100, 'published', 0, 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t_inserted;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t_inserted) <> 9 THEN
    RAISE EXCEPTION 'S12 FAIL: inserted published at % (expected 9)',
      (SELECT commission_rate FROM tournaments WHERE id = v_t_inserted);
  END IF;
  RAISE NOTICE 'S12 PASS — a row inserted as published takes the schedule''s rate, not its own';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
