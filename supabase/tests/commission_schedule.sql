-- =============================================================================
-- DB regression test for the commission schedule (#856), per pricing plan
-- (#1058, #1101: 29*_commission_rates_*.sql):
--   S1  only platform admins can schedule or cancel a change, and clients
--       can't call either function at all
--   S2  an increase less than 30 days out is refused
--   S3  an increase 30 or more days out is accepted, from then on only
--   S4  one pending change per plan: another on the same plan is refused
--       until it's cancelled, while the other plan stays free
--   S5  a pending change can be cancelled, once
--   S6  a reduction effective now is accepted; one dated in the past takes
--       effect now; a change in effect can't be cancelled
--   S7  bad terms and no-op changes are refused; the minimum goes up to the
--       lowest paid entry (min_paid_entry_cents) and no further, and none in
--       the schedule is above it
--   S8  an increase is measured against the terms in effect now
--   S9  a higher minimum is an increase, even at a lower rate; a lower
--       minimum alone is a reduction
--   S10 a plan's terms come only from its own changes
--
-- How a published tournament fixes its terms lives with tournament_details
-- (#1103).
--
-- The schedule is emptied and reseeded inside the transaction (standard 8% /
-- 200 sen, sports_body 5% / 200 sen), so the test doesn't depend on what the
-- database already holds.
--
-- HOW TO RUN: bash supabase/tests/run.sh supabase/tests/commission_schedule.sql
-- Runs inside a transaction that ROLLBACKs, so it persists NOTHING. A failing
-- assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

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

CREATE FUNCTION pg_temp.terms(p_plan pricing_plan, p_at timestamptz)
RETURNS text
LANGUAGE sql AS $$
  SELECT r.rate::text || '/' || r.min_cents::text FROM commission_rate_at(p_plan, p_at) r;
$$;

DO $$
DECLARE
  v_admin     uuid;
  v_player    uuid;
  v_change    commission_rates;
  v_reduction commission_rates;
  v_state     text;
BEGIN
  IF EXISTS (SELECT 1 FROM commission_rates WHERE min_cents > min_paid_entry_cents()) THEN
    RAISE EXCEPTION 'S7 FAIL: a minimum in the schedule is above the lowest paid entry (% sen)', min_paid_entry_cents();
  END IF;
  DELETE FROM commission_rates;
  INSERT INTO commission_rates (plan, rate, min_cents, effective_at) VALUES
    ('standard',    8, 200, now() - interval '1 year'),
    ('sports_body', 5, 200, now() - interval '1 year');

  v_admin  := test.admin('commission-admin@test.local');
  v_player := test.account('commission-player@test.local', 'Player', 'T');

  -- ===== S1: platform admins only ===========================================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 5, 200, now(), %L)', v_player),
    'COMMISSION_FORBIDDEN%', 'S1 (non-admin)');
  PERFORM pg_temp.expect_error(
    'SELECT schedule_commission_change(''standard'', 5, 200, now(), NULL)',
    'COMMISSION_FORBIDDEN%', 'S1 (no admin)');
  FOREACH v_state IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_state);
      PERFORM schedule_commission_change('standard', 5, 200, now(), v_admin);
      RAISE EXCEPTION 'S1 FAIL: % could call schedule_commission_change', v_state;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_state);
      PERFORM cancel_commission_change(1::smallint, v_admin);
      RAISE EXCEPTION 'S1 FAIL: % could call cancel_commission_change', v_state;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    RESET ROLE;
  END LOOP;
  IF (SELECT count(*) FROM commission_rates) <> 2 THEN
    RAISE EXCEPTION 'S1 FAIL: a refused call still wrote to the schedule';
  END IF;
  RAISE NOTICE 'S1 PASS — non-admins and client roles cannot schedule or cancel (cancel by a non-admin: S4)';

  -- ===== S2: an increase under 30 days out is refused =======================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 9, 200, now() + interval ''27 days'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S2 (27 days)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 9, 200, now() + interval ''30 days'' - interval ''1 second'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S2 (a second short of 30 days)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 9, 200, NULL, %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S2 (immediately)');
  RAISE NOTICE 'S2 PASS — an increase less than 30 days out is refused';

  -- ===== S3: an increase 30 days out is accepted ============================
  v_change := schedule_commission_change('standard', 9, 250, now() + interval '30 days', v_admin);
  IF v_change.plan <> 'standard' OR v_change.rate <> 9 OR v_change.min_cents <> 250
     OR v_change.effective_at <> now() + interval '30 days'
     OR v_change.created_by IS DISTINCT FROM v_admin OR v_change.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'S3 FAIL: unexpected row %', row_to_json(v_change);
  END IF;
  IF pg_temp.terms('standard', now()) <> '8.00/200'
     OR pg_temp.terms('standard', now() + interval '30 days' - interval '1 second') <> '8.00/200'
     OR pg_temp.terms('standard', now() + interval '30 days') <> '9.00/250' THEN
    RAISE EXCEPTION 'S3 FAIL: terms now % / just before % / at %',
      pg_temp.terms('standard', now()),
      pg_temp.terms('standard', now() + interval '30 days' - interval '1 second'),
      pg_temp.terms('standard', now() + interval '30 days');
  END IF;
  RAISE NOTICE 'S3 PASS — an increase 30 days out is accepted and applies from its effective date';

  -- ===== S4: one pending change per plan ====================================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 7, 200, now(), %L)', v_admin),
    'COMMISSION_CHANGE_PENDING%', 'S4 (a reduction)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 10, 200, now() + interval ''60 days'', %L)', v_admin),
    'COMMISSION_CHANGE_PENDING%', 'S4 (a later increase)');
  v_reduction := schedule_commission_change('sports_body', 6, 200, now() + interval '30 days', v_admin);
  IF v_reduction.plan <> 'sports_body' THEN
    RAISE EXCEPTION 'S4 FAIL: the other plan''s change landed on %', v_reduction.plan;
  END IF;
  PERFORM cancel_commission_change(v_reduction.id, v_admin);
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(%s::smallint, %L)', v_change.id, v_player),
    'COMMISSION_FORBIDDEN%', 'S4 (cancel by a non-admin)');
  RAISE NOTICE 'S4 PASS — a second change on a plan is refused while one is pending, the other plan is unaffected, and only an admin may cancel';

  -- ===== S5: cancel the pending change ======================================
  v_change := cancel_commission_change(v_change.id, v_admin);
  IF v_change.cancelled_at IS NULL OR v_change.cancelled_by IS DISTINCT FROM v_admin THEN
    RAISE EXCEPTION 'S5 FAIL: cancellation not recorded: %', row_to_json(v_change);
  END IF;
  IF pg_temp.terms('standard', now() + interval '29 days') <> '8.00/200' THEN
    RAISE EXCEPTION 'S5 FAIL: the cancelled increase still applies (% in 29 days)',
      pg_temp.terms('standard', now() + interval '29 days');
  END IF;
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(%s::smallint, %L)', v_change.id, v_admin),
    'COMMISSION_CHANGE_ALREADY_CANCELLED%', 'S5 (twice)');
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(32000::smallint, %L)', v_admin),
    'commission change % not found', 'S5 (unknown id)');
  RAISE NOTICE 'S5 PASS — a pending change can be cancelled once, and then never applies';

  -- ===== S6: reductions take effect at any time =============================
  v_reduction := schedule_commission_change('standard', 7.5, 200, now(), v_admin);
  IF v_reduction.effective_at <> now() OR pg_temp.terms('standard', now()) <> '7.50/200' THEN
    RAISE EXCEPTION 'S6 FAIL: a reduction effective now gave % at %',
      pg_temp.terms('standard', now()), v_reduction.effective_at;
  END IF;
  -- Today at 00:00 Malaysia time is in the past by the time it's submitted.
  v_reduction := schedule_commission_change('standard', 7, 200, now() - interval '1 day', v_admin);
  IF v_reduction.effective_at <> now() OR pg_temp.terms('standard', now()) <> '7.00/200' THEN
    RAISE EXCEPTION 'S6 FAIL: a back-dated reduction is effective at % with % now (expected now, 7.00/200)',
      v_reduction.effective_at, pg_temp.terms('standard', now());
  END IF;
  IF pg_temp.terms('standard', now() - interval '1 second') <> '8.00/200' THEN
    RAISE EXCEPTION 'S6 FAIL: a back-dated reduction rewrote the past (% a second ago)',
      pg_temp.terms('standard', now() - interval '1 second');
  END IF;
  PERFORM pg_temp.expect_error(
    format('SELECT cancel_commission_change(%s::smallint, %L)', v_reduction.id, v_admin),
    'COMMISSION_CHANGE_IN_EFFECT%', 'S6 (cancel in effect)');
  RAISE NOTICE 'S6 PASS — reductions apply immediately, a past date means now, and an applied change cannot be cancelled';

  -- ===== S7: bad terms and no-op changes ====================================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 7, 200, NULL, %L)', v_admin),
    'COMMISSION_RATE_UNCHANGED%', 'S7 (unchanged)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 6.125, 200, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (3 decimals)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', -1, 200, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (negative rate)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 100, 200, now() + interval ''60 days'', %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (100%)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', NULL, 200, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (null rate)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 6, -1, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (negative minimum)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 6, %s, now() + interval ''60 days'', %L)',
           min_paid_entry_cents() + 1, v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (minimum above the lowest paid entry)');
  v_change := schedule_commission_change('standard', 6, min_paid_entry_cents(), now() + interval '60 days', v_admin);
  IF (compute_registration_amounts(min_paid_entry_cents(), v_change.rate, v_change.min_cents)).net_amount_cents < 0 THEN
    RAISE EXCEPTION 'S7 FAIL: the highest minimum leaves the organizer owing on the lowest paid entry';
  END IF;
  PERFORM cancel_commission_change(v_change.id, v_admin);
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 6, NULL, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (null minimum)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(NULL, 6, 200, NULL, %L)', v_admin),
    'INVALID_COMMISSION_RATE%', 'S7 (no plan)');
  RAISE NOTICE 'S7 PASS — no plan, rates outside 0-99.99 or with 3 decimals, a missing or negative minimum or one above the lowest paid entry, or terms already in effect are refused';

  -- ===== S8: "increase" means above the terms in effect now =================
  -- 7.5 was the rate a moment ago, but the rate now is 7.
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 7.5, 200, now() + interval ''10 days'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S8');
  RAISE NOTICE 'S8 PASS — an increase is measured against the terms in effect now';

  -- ===== S9: the minimum counts as part of the terms ========================
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 7, 300, now() + interval ''10 days'', %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S9 (higher minimum)');
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''standard'', 6, 300, now(), %L)', v_admin),
    'COMMISSION_INCREASE_TOO_SOON%', 'S9 (lower rate, higher minimum)');
  v_reduction := schedule_commission_change('standard', 7, 100, now(), v_admin);
  IF pg_temp.terms('standard', now()) <> '7.00/100' THEN
    RAISE EXCEPTION 'S9 FAIL: a lower minimum gave % now', pg_temp.terms('standard', now());
  END IF;
  v_change := schedule_commission_change('standard', 7, 300, now() + interval '30 days', v_admin);
  IF pg_temp.terms('standard', now() + interval '30 days') <> '7.00/300' THEN
    RAISE EXCEPTION 'S9 FAIL: a higher minimum 30 days out gave %',
      pg_temp.terms('standard', now() + interval '30 days');
  END IF;
  RAISE NOTICE 'S9 PASS — a higher minimum needs 30 days'' notice even at a lower rate, and a lower one applies at once';

  -- ===== S10: plans keep their own schedules ================================
  IF pg_temp.terms('sports_body', now()) <> '5.00/200'
     OR pg_temp.terms('sports_body', now() + interval '60 days') <> '5.00/200' THEN
    RAISE EXCEPTION 'S10 FAIL: sports_body terms now % / in 60 days % (expected 5.00/200)',
      pg_temp.terms('sports_body', now()),
      pg_temp.terms('sports_body', now() + interval '60 days');
  END IF;
  PERFORM pg_temp.expect_error(
    format('SELECT schedule_commission_change(''sports_body'', 5, 200, NULL, %L)', v_admin),
    'COMMISSION_RATE_UNCHANGED%', 'S10 (sports_body unchanged)');
  RAISE NOTICE 'S10 PASS — each plan''s terms come only from its own changes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
