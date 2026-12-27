-- =============================================================================
-- Regression test for audit-log retention and pruning (#507).
--
-- Covers:
--   R1  a pointer-only registrations update (current_payment_id) writes no
--       audit row; the checkout writes the registration and payment inserts
--       only; any other registrations update is still audited
--   R2  every audited table, money included, loses its rows at 1 year: a row
--       13 months old is past retention, one 11 months old isn't
--   R3  dry run reports per-table counts and deletes nothing
--   R4  a real run deletes exactly the rows past retention, whatever the
--       registration's state; the money records themselves stay
--   R5  p_limit caps the rows deleted per call, oldest first
--   R6  bad arguments are refused, and only service_role may execute the
--       functions
--   R7  audit_logs_storage() reports a size
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs. A failing assertion
-- RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org          uuid;
  v_tournament   uuid;
  v_paid_user    uuid;
  v_unpaid_user  uuid;
  v_recent_user  uuid;
  v_old_user     uuid;
  v_res          jsonb;
  v_paid_reg     uuid;
  v_paid_pay     bigint;
  v_unpaid_reg   uuid;
  v_unpaid_pay   bigint;
  v_recent_reg   uuid;
  v_n            bigint;
  v_m            bigint;
  v_eligible     bigint;
  v_deleted      bigint;
  v_oldest       bigint;
  v_raised       boolean;
  v_names        text;
  v_row          record;
BEGIN
  -- ---- fixtures -------------------------------------------------------------
  v_org := test.organization('RETENTION ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_paid_user := test.account('ret-paid@test.local', 'P', 'T');
  v_unpaid_user := test.account('ret-unpaid@test.local', 'U', 'T');
  v_recent_user := test.account('ret-recent@test.local', 'R', 'T');
  v_old_user := test.account('ret-old@test.local', 'O', 'T');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'RETENTION T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_tournament;

  -- ===== R1 ==================================================================
  v_res        := test.create_registration_with_payment(test.pid(v_paid_user), v_tournament, 'standard', 4000);
  v_paid_reg   := (v_res ->> 'registration_id')::uuid;
  v_paid_pay   := (v_res ->> 'payment_id')::bigint;

  SELECT count(*) INTO v_n FROM audit_logs
    WHERE table_name = 'registrations' AND record_id = v_paid_reg::text;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'R1 FAILED: checkout wrote % registrations audit rows, expected only the insert', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs
                 WHERE table_name = 'payments' AND record_id = v_paid_pay::text AND action = 'INSERT') THEN
    RAISE EXCEPTION 'R1 FAILED: the payment insert was not audited';
  END IF;

  UPDATE registrations SET current_payment_id = NULL WHERE id = v_paid_reg;
  UPDATE registrations SET current_payment_id = v_paid_pay WHERE id = v_paid_reg;
  SELECT count(*) INTO v_n FROM audit_logs
    WHERE table_name = 'registrations' AND record_id = v_paid_reg::text;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'R1 FAILED: a pointer-only update was audited';
  END IF;

  PERFORM test.settle_registration_payment(v_paid_pay, true, NULL, 'fpx');
  SELECT count(*) INTO v_n FROM audit_logs
    WHERE table_name = 'registrations' AND record_id = v_paid_reg::text AND action = 'UPDATE';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'R1 FAILED: confirming the registration was not audited (got % updates)', v_n;
  END IF;

  v_res        := test.create_registration_with_payment(test.pid(v_unpaid_user), v_tournament, 'standard', 4000);
  v_unpaid_reg := (v_res ->> 'registration_id')::uuid;
  v_unpaid_pay := (v_res ->> 'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_unpaid_pay, false);
  IF (SELECT status FROM registrations WHERE id = v_unpaid_reg) <> 'cancelled' THEN
    RAISE EXCEPTION 'R1 FAILED: fixture registration did not fail';
  END IF;

  v_res        := test.create_registration_with_payment(test.pid(v_recent_user), v_tournament, 'standard', 4000);
  v_recent_reg := (v_res ->> 'registration_id')::uuid;

  -- ===== R2 ==================================================================
  DELETE FROM audit_logs WHERE created_at < now() - interval '1 year';
  INSERT INTO audit_logs (table_name, record_id, action, new_data, created_at)
  SELECT c.relname, 'ret-' || age, 'INSERT', '{}'::jsonb, now() - age * interval '1 month'
  FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
  CROSS JOIN unnest(ARRAY[11, 13]) AS age
  WHERE g.tgname = 'audit_trail';
  SELECT string_agg(COALESCE(p.audited_table, t.relname) || ' ' || COALESCE(p.eligible, 0), ', ') INTO v_names
    FROM prune_audit_logs() p
    FULL JOIN (
      SELECT c.relname::text FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
      WHERE g.tgname = 'audit_trail'
    ) t ON t.relname = p.audited_table
    WHERE p.eligible IS DISTINCT FROM 1 OR t.relname IS NULL;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'R2 FAILED: only each audited table''s 13-month-old row should be past retention, got %', v_names;
  END IF;

  UPDATE audit_logs SET created_at = now() - interval '2 years'
    WHERE table_name = 'users' AND record_id = v_old_user::text;
  UPDATE audit_logs SET created_at = now() - interval '13 months'
    WHERE (table_name = 'registrations' AND record_id IN (v_paid_reg::text, v_unpaid_reg::text))
       OR (table_name = 'payments' AND record_id = v_paid_pay::text);
  UPDATE audit_logs SET created_at = now() - interval '11 months'
    WHERE table_name = 'registrations' AND record_id = v_recent_reg::text;
  SELECT count(*) INTO v_oldest FROM audit_logs
    WHERE table_name = 'users' AND created_at < now() - interval '23 months';

  -- ===== R3 ==================================================================
  SELECT count(*) INTO v_m FROM audit_logs;
  SELECT count(*) INTO v_eligible FROM audit_logs WHERE created_at < now() - interval '1 year';
  SELECT sum(eligible), sum(deleted) INTO v_n, v_deleted FROM prune_audit_logs();
  IF v_n <> v_eligible OR v_deleted <> 0 OR (SELECT count(*) FROM audit_logs) <> v_m THEN
    RAISE EXCEPTION 'R3 FAILED: the dry run found % of % rows and deleted %', v_n, v_eligible, v_deleted;
  END IF;

  -- ===== R5 (before R4 empties the queue) ====================================
  SELECT sum(deleted) INTO v_n FROM prune_audit_logs(false, 1);
  IF v_n <> 1 OR (SELECT count(*) FROM audit_logs) <> v_m - 1 THEN
    RAISE EXCEPTION 'R5 FAILED: p_limit 1 deleted % rows', v_n;
  END IF;
  IF (SELECT count(*) FROM audit_logs WHERE table_name = 'users' AND created_at < now() - interval '23 months') <> v_oldest - 1 THEN
    RAISE EXCEPTION 'R5 FAILED: the deleted row was not one of the oldest';
  END IF;

  -- ===== R4 ==================================================================
  SELECT sum(deleted) INTO v_n FROM prune_audit_logs(false, 2147483647);
  IF v_n <> v_eligible - 1 OR (SELECT count(*) FROM audit_logs) <> v_m - v_eligible
     OR EXISTS (SELECT 1 FROM prune_audit_logs()) THEN
    RAISE EXCEPTION 'R4 FAILED: deleted % rows, expected the % left past retention', v_n, v_eligible - 1;
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'registrations' AND record_id IN (v_paid_reg::text, v_unpaid_reg::text)) THEN
    RAISE EXCEPTION 'R4 FAILED: a registration kept 13-month-old history';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'registrations' AND record_id = v_recent_reg::text) THEN
    RAISE EXCEPTION 'R4 FAILED: 11-month-old history was deleted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM payments WHERE id = v_paid_pay)
     OR NOT EXISTS (SELECT 1 FROM registrations WHERE id = v_paid_reg AND status = 'confirmed') THEN
    RAISE EXCEPTION 'R4 FAILED: pruning touched the money records themselves';
  END IF;

  -- ===== R6 ==================================================================
  v_raised := false;
  BEGIN
    PERFORM prune_audit_logs(false, 0);
  EXCEPTION WHEN raise_exception THEN
    v_raised := SQLERRM = 'LIMIT_REQUIRED';
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'R6 FAILED: a zero limit was accepted';
  END IF;
  v_raised := false;
  BEGIN
    PERFORM prune_audit_logs(NULL);
  EXCEPTION WHEN raise_exception THEN
    v_raised := SQLERRM = 'DRY_RUN_REQUIRED';
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'R6 FAILED: a NULL dry-run flag was accepted';
  END IF;

  FOR v_row IN SELECT unnest(ARRAY[
    'prune_audit_logs(boolean, integer)', 'audit_logs_storage()'
  ]) AS fn LOOP
    IF has_function_privilege('anon', v_row.fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_row.fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'R6 FAILED: % is executable by anon or authenticated', v_row.fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_row.fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'R6 FAILED: % is not executable by service_role', v_row.fn;
    END IF;
  END LOOP;

  -- ===== R7 ==================================================================
  IF (SELECT total_bytes FROM audit_logs_storage()) <= 0 THEN
    RAISE EXCEPTION 'R7 FAILED: audit_logs_storage reports no size';
  END IF;

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
