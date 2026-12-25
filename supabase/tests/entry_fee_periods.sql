-- =============================================================================
-- DB regression test for entry-fee periods (#1105,
-- trg_tournament_entry_fees_periods): every fee's early bird and late period
-- fit the tournament they belong to.
--
-- Covers:
--   P1  an early bird ending at the registration deadline is accepted; one
--       ending after it is refused
--   P2  a late fee starts 24 to 72 hours before the registration deadline
--   P3  moving the deadline moves the late fee with it, and is refused when an
--       early bird would end after the deadline or after the late fee starts
--   P4  the check waits for the commit, so a statement can move the deadline
--       and the next one fix the fee
--   P5  a draft without a deadline yet skips the comparisons it can't make
--   P6  update_tournament moves the deadline and the fees' periods in one edit
--
-- The check is deferred to commit and this suite ROLLBACKs, so each scenario
-- forces it with SET CONSTRAINTS ... IMMEDIATE.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it
-- persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.expect_periods_error(p_sql text, p_label text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
    SET CONSTRAINTS trg_tournament_entry_fees_periods IMMEDIATE;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'ENTRY_FEE_PERIODS:%' THEN
      RAISE EXCEPTION '% FAIL: expected ENTRY_FEE_PERIODS, got: %', p_label, SQLERRM;
    END IF;
    SET CONSTRAINTS trg_tournament_entry_fees_periods DEFERRED;
    RETURN;
  END;
  SET CONSTRAINTS trg_tournament_entry_fees_periods DEFERRED;
  RAISE EXCEPTION '% FAIL: expected ENTRY_FEE_PERIODS, but it was accepted', p_label;
END;
$$;

CREATE FUNCTION pg_temp.fee_sql(p_t uuid, p_user uuid, p_fee jsonb)
RETURNS text
LANGUAGE sql AS $$
  SELECT format('SELECT replace_tournament_entry_fees(%L, %L, %L::jsonb)',
                p_t, p_user, jsonb_build_array(p_fee));
$$;

CREATE FUNCTION pg_temp.accept(p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  SET CONSTRAINTS trg_tournament_entry_fees_periods IMMEDIATE;
  SET CONSTRAINTS trg_tournament_entry_fees_periods DEFERRED;
END;
$$;

DO $$
DECLARE
  v_owner    uuid := test.account('periods-owner@test.local', 'Per', 'Iods');
  v_org      uuid := test.organization('PERIODS ORG');
  v_t        uuid;
  v_draft    uuid;
  v_start    date := current_date + 30;
  v_round1   timestamptz;
  v_deadline timestamptz;
BEGIN
  PERFORM test.grant(v_owner, 'owner', v_org);
  v_round1   := v_start::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur';
  v_deadline := v_round1 - interval '12 hours';

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants
  ) VALUES (
    v_org, 'PERIODS', 'Venue', 'Selangor', 'Shah Alam',
    v_start, v_start + 1, v_deadline,
    'classical', 9, 'swiss', 90, 30, 100
  ) RETURNING id INTO v_t;

  -- ===== P1 ================================================================
  PERFORM pg_temp.accept(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_deadline, 'early_bird_discount_cents', 1000)));
  PERFORM pg_temp.expect_periods_error(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_deadline + interval '1 second', 'early_bird_discount_cents', 1000)),
    'P1 early bird after the deadline');
  RAISE NOTICE 'P1 PASS — the early bird ends by the registration deadline';

  -- ===== P2 ================================================================
  PERFORM pg_temp.accept(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'late_from', v_deadline - interval '72 hours', 'late_fee_cents', 1000)));
  PERFORM pg_temp.accept(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'late_from', v_deadline - interval '24 hours', 'late_fee_cents', 1000)));
  PERFORM pg_temp.expect_periods_error(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'late_from', v_deadline - interval '73 hours', 'late_fee_cents', 1000)),
    'P2 late fee more than 72 hours before the deadline');
  PERFORM pg_temp.expect_periods_error(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'late_from', v_deadline - interval '23 hours', 'late_fee_cents', 1000)),
    'P2 late fee less than 24 hours before the deadline');
  RAISE NOTICE 'P2 PASS — the late fee starts 24 to 72 hours before the registration deadline';

  -- ===== P3 ================================================================
  PERFORM pg_temp.accept(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_deadline - interval '5 days', 'early_bird_discount_cents', 1000,
    'late_from', v_deadline - interval '72 hours', 'late_fee_cents', 1000)));
  PERFORM pg_temp.accept(format(
    'UPDATE tournaments SET registration_deadline = %L WHERE id = %L',
    v_deadline - interval '1 day', v_t));
  IF (SELECT late_from FROM tournament_entry_fees WHERE tournament_id = v_t) <> v_deadline - interval '4 days' THEN
    RAISE EXCEPTION 'P3 FAIL: the late fee did not follow the deadline';
  END IF;
  PERFORM pg_temp.expect_periods_error(format(
    'UPDATE tournaments SET registration_deadline = %L WHERE id = %L',
    v_deadline - interval '3 days', v_t), 'P3 late fee moved before the early bird ends');
  UPDATE tournaments SET registration_deadline = v_deadline WHERE id = v_t;
  PERFORM replace_tournament_entry_fees(v_t, v_owner, jsonb_build_array(jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_deadline - interval '5 days', 'early_bird_discount_cents', 1000)));
  PERFORM pg_temp.expect_periods_error(format(
    'UPDATE tournaments SET registration_deadline = %L WHERE id = %L',
    v_deadline - interval '6 days', v_t), 'P3 deadline before the early bird ends');
  RAISE NOTICE 'P3 PASS — the late fee follows the deadline, which can''t move before the early bird ends';

  -- ===== P4 ================================================================
  UPDATE tournaments SET registration_deadline = v_deadline - interval '6 days' WHERE id = v_t;
  PERFORM replace_tournament_entry_fees(v_t, v_owner, jsonb_build_array(jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_deadline - interval '7 days', 'early_bird_discount_cents', 1000)));
  SET CONSTRAINTS trg_tournament_entry_fees_periods IMMEDIATE;
  SET CONSTRAINTS trg_tournament_entry_fees_periods DEFERRED;
  RAISE NOTICE 'P4 PASS — the check waits for the commit, so the deadline and the fee can move in turn';

  -- ===== P5 ================================================================
  INSERT INTO tournaments (organization_id, name, venue_state, start_date)
  VALUES (v_org, 'PERIODS DRAFT', 'Selangor', v_start)
  RETURNING id INTO v_draft;
  PERFORM pg_temp.accept(pg_temp.fee_sql(v_draft, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_round1 - interval '3 days', 'early_bird_discount_cents', 1000,
    'late_from', v_round1 - interval '36 hours', 'late_fee_cents', 1000)));
  RAISE NOTICE 'P5 PASS — a draft without a deadline skips the checks it can''t make yet';

  -- ===== P6 ================================================================
  PERFORM pg_temp.accept(pg_temp.fee_sql(v_t, v_owner, jsonb_build_object(
    'tier', 'standard', 'amount_cents', 5000,
    'early_bird_until', v_deadline - interval '9 days', 'early_bird_discount_cents', 1000,
    'late_from', v_deadline - interval '8 days', 'late_fee_cents', 1000)));
  PERFORM pg_temp.accept(format('SELECT update_tournament(%L, %L, %L, %L)', v_t, v_owner,
    jsonb_build_object('registration_deadline', v_deadline - interval '12 days'),
    jsonb_build_array(jsonb_build_object(
      'tier', 'standard', 'amount_cents', 5000,
      'early_bird_until', v_deadline - interval '15 days', 'early_bird_discount_cents', 1000,
      'late_from', v_deadline - interval '14 days', 'late_fee_cents', 1000))));
  IF NOT EXISTS (
    SELECT 1 FROM tournament_entry_fees f JOIN tournaments t ON t.id = f.tournament_id
    WHERE t.id = v_t AND t.registration_deadline = v_deadline - interval '12 days'
      AND f.early_bird_until = v_deadline - interval '15 days' AND f.late_from = v_deadline - interval '14 days'
  ) THEN
    RAISE EXCEPTION 'P6 FAIL: the deadline and the fee dates should be saved as sent';
  END IF;
  RAISE NOTICE 'P6 PASS — one edit moves the deadline, the early bird and the late price together';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
