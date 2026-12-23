-- =============================================================================
-- Regression test for audit-log retention and pruning (#507).
--
-- Covers:
--   R1  a pointer-only registrations update (current_payment_id) writes no
--       audit row; the checkout writes the registration and payment inserts
--       only; any other registrations update is still audited
--   R2  the policy names every audited table and no other; money tables are
--       kept 7 years and the rest 1 year, with registrations split by whether
--       they were ever confirmed
--   R3  dry run reports per-table counts and deletes nothing
--   R4  a real run deletes rows past retention: 1-year tables, an unpaid
--       registration's rows over 1 year old once its tournament closed
--       registration, and money rows over 7 years old. It keeps recent rows,
--       an unpaid registration on a tournament still open however old its
--       rows, and 6-year-old rows of paid registrations and of every money
--       table, even with an unbounded limit
--   R5  p_limit caps the rows deleted per call
--   R6  bad arguments are refused, and only service_role may execute the
--       functions
--   R7  audit_logs_storage() reports a size
--   R8  an unpaid registration on an open tournament, kept by R4, is retried
--       and paid with its earlier history intact
--
-- A prune racing a late settlement needs two sessions; see
-- audit_log_retention_race.sql.
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs. A failing assertion
-- RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  c_financial constant text[] := ARRAY[
    'payments', 'checkout_attempts', 'refunds', 'chargebacks', 'payouts',
    'early_payout_requests', 'organization_bank_accounts',
    'organization_pricing_plans', 'commission_rates', 'tournaments',
    'tournament_details', 'tournament_entry_fees', 'tournament_prizes',
    'tournament_cancellation_requests', 'tournament_reschedule_requests',
    'tournament_reschedule_responses'
  ];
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
  v_closed_t     uuid;
  v_recent_t     uuid;
  v_closed_user  uuid;
  v_rclosed_user uuid;
  v_closed_reg   uuid;
  v_rclosed_reg  uuid;
  v_n            bigint;
  v_m            bigint;
  v_fin_ids      bigint[];
  v_eligible     bigint;
  v_raised       boolean;
  v_names        text;
  v_old_ids      bigint[];
  v_row          record;
BEGIN
  -- ---- fixtures -------------------------------------------------------------
  v_org := test.organization('RETENTION ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_paid_user := test.account('ret-paid@test.local', 'P', 'T');
  v_unpaid_user := test.account('ret-unpaid@test.local', 'U', 'T');
  v_recent_user := test.account('ret-recent@test.local', 'R', 'T');
  v_old_user := test.account('ret-old@test.local', 'O', 'T');
  v_closed_user := test.account('ret-closed@test.local', 'C', 'T');
  v_rclosed_user := test.account('ret-rclosed@test.local', 'D', 'T');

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

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status,
    slug, published_at, registration_closed_at
  )
  SELECT v_org, n, 'Venue', 'Selangor', 'Address',
         current_date + 30, current_date + 31, now() + interval '20 days',
         'classical', 9, 'swiss',
         90, 30,
         100, 'published',
         't-' || gen_random_uuid(), now() + interval '19 days', now() + interval '20 days'
  FROM unnest(ARRAY['RETENTION CLOSED T', 'RETENTION RECENTLY CLOSED T']) AS n;
  SELECT id INTO v_closed_t FROM tournaments WHERE organization_id = v_org AND name = 'RETENTION CLOSED T';
  SELECT id INTO v_recent_t FROM tournaments WHERE organization_id = v_org AND name = 'RETENTION RECENTLY CLOSED T';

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

  v_res        := test.create_registration_with_payment(test.pid(v_closed_user), v_closed_t, 'standard', 4000);
  v_closed_reg := (v_res ->> 'registration_id')::uuid;
  PERFORM test.settle_registration_payment((v_res ->> 'payment_id')::bigint, false);
  v_res         := test.create_registration_with_payment(test.pid(v_rclosed_user), v_recent_t, 'standard', 4000);
  v_rclosed_reg := (v_res ->> 'registration_id')::uuid;
  PERFORM test.settle_registration_payment((v_res ->> 'payment_id')::bigint, false);

  UPDATE tournaments SET registration_closed_at = now() - interval '40 days' WHERE id = v_closed_t;
  UPDATE tournaments SET registration_closed_at = now() - interval '10 days' WHERE id = v_recent_t;

  -- ===== R2 ==================================================================
  SELECT string_agg(COALESCE(p.audited_table, t.relname), ', ') INTO v_names
    FROM (SELECT DISTINCT audited_table FROM audit_log_retention()) p
    FULL JOIN (
      SELECT c.relname::text FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
      WHERE g.tgname = 'audit_trail'
    ) t ON t.relname = p.audited_table
    WHERE p.audited_table IS NULL OR t.relname IS NULL;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'R2 FAILED: audited with no retention period, or the reverse: %. Add it to audit_log_retention().', v_names;
  END IF;
  SELECT string_agg(p.audited_table || ' ' || p.keep_for || ' ' || p.scope, ', ') INTO v_names
    FROM audit_log_retention() p
    WHERE (p.audited_table, p.keep_for, p.scope) NOT IN (
      ('registrations', interval '7 years', 'paid'), ('registrations', interval '1 year', 'unpaid'))
      AND (p.scope <> 'all'
           OR p.keep_for <> CASE WHEN p.audited_table = ANY (c_financial)
                                 THEN interval '7 years' ELSE interval '1 year' END);
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'R2 FAILED: wrong period for %', v_names;
  END IF;

  -- ---- age the fixtures' history -------------------------------------------
  UPDATE audit_logs SET created_at = now() - interval '2 years'
    WHERE table_name = 'users' AND record_id = v_old_user::text;
  UPDATE audit_logs SET created_at = now() - interval '6 years'
    WHERE (table_name = 'registrations' AND record_id = v_paid_reg::text)
       OR (table_name = 'payments' AND record_id IN (v_paid_pay::text, v_unpaid_pay::text))
       OR (table_name = 'tournaments' AND record_id = v_tournament::text);
  UPDATE audit_logs SET created_at = now() - interval '13 months'
    WHERE table_name = 'registrations'
      AND record_id IN (v_unpaid_reg::text, v_closed_reg::text);
  UPDATE audit_logs SET created_at = now() - interval '11 months'
    WHERE table_name = 'registrations' AND record_id = v_rclosed_reg::text;
  UPDATE audit_logs SET created_at = now() - interval '10 days'
    WHERE table_name = 'registrations' AND record_id = v_recent_reg::text;

  WITH ins AS (
    INSERT INTO audit_logs (table_name, record_id, action, new_data, created_at)
    SELECT t, gen_random_uuid()::text, 'INSERT', '{}'::jsonb, now() - interval '6 years'
    FROM unnest(c_financial) AS t
    RETURNING id
  )
  SELECT array_agg(id) INTO v_fin_ids FROM ins;
  WITH ins AS (
    INSERT INTO audit_logs (table_name, record_id, action, new_data, created_at)
    SELECT t, gen_random_uuid()::text, 'INSERT', '{}'::jsonb, now() - interval '8 years'
    FROM unnest(c_financial) AS t
    RETURNING id
  )
  SELECT array_agg(id) INTO v_old_ids FROM ins;

  -- ===== R3 ==================================================================
  SELECT count(*) INTO v_m FROM audit_logs;
  SELECT eligible INTO v_n FROM prune_audit_logs() WHERE audited_table = 'users';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'R3 FAILED: dry run reports no users rows past retention';
  END IF;
  SELECT sum(eligible) INTO v_n FROM prune_audit_logs(true) WHERE audited_table = 'registrations';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'R3 FAILED: dry run reports no unpaid registration rows past retention';
  END IF;
  IF EXISTS (SELECT 1 FROM prune_audit_logs(true) WHERE deleted <> 0) THEN
    RAISE EXCEPTION 'R3 FAILED: dry run reports deletions';
  END IF;
  IF (SELECT count(*) FROM audit_logs) <> v_m THEN
    RAISE EXCEPTION 'R3 FAILED: dry run deleted rows';
  END IF;

  -- ===== R5 (before R4 empties the queue) ====================================
  SELECT count(*) INTO v_m FROM audit_logs;
  SELECT sum(eligible) INTO v_eligible FROM prune_audit_logs(true);
  SELECT sum(deleted) INTO v_n FROM prune_audit_logs(false, 1);
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'R5 FAILED: p_limit 1 deleted % rows', v_n;
  END IF;
  IF (SELECT count(*) FROM audit_logs) <> v_m - 1 THEN
    RAISE EXCEPTION 'R5 FAILED: the reported deletion does not match the table';
  END IF;
  IF (SELECT sum(eligible) FROM prune_audit_logs(true)) <> v_eligible - 1 THEN
    RAISE EXCEPTION 'R5 FAILED: the deleted row was not one past retention';
  END IF;

  -- ===== R4 ==================================================================
  PERFORM prune_audit_logs(false, 2147483647);

  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'users' AND record_id = v_old_user::text) THEN
    RAISE EXCEPTION 'R4 FAILED: a 2-year-old users row survived';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'registrations' AND record_id = v_closed_reg::text) THEN
    RAISE EXCEPTION 'R4 FAILED: an unpaid registration kept 13-month-old history after registration closed';
  END IF;
  SELECT count(*) INTO v_n FROM audit_logs WHERE table_name = 'registrations' AND record_id = v_unpaid_reg::text;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'R4 FAILED: an unpaid registration on an open tournament lost history (% rows left)', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'registrations' AND record_id = v_rclosed_reg::text) THEN
    RAISE EXCEPTION 'R4 FAILED: an unpaid registration lost 11-month-old history';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'users' AND record_id = v_recent_user::text) THEN
    RAISE EXCEPTION 'R4 FAILED: a recent users row was deleted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'registrations' AND record_id = v_recent_reg::text) THEN
    RAISE EXCEPTION 'R4 FAILED: a 10-day-old unpaid registration row was deleted';
  END IF;
  SELECT count(*) INTO v_n FROM audit_logs WHERE table_name = 'registrations' AND record_id = v_paid_reg::text;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'R4 FAILED: a paid registration lost history (% rows left)', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'payments' AND record_id = v_unpaid_pay::text) THEN
    RAISE EXCEPTION 'R4 FAILED: a failed payment attempt''s audit row was deleted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'tournaments' AND record_id = v_tournament::text) THEN
    RAISE EXCEPTION 'R4 FAILED: a tournament audit row was deleted';
  END IF;
  SELECT count(*) INTO v_n FROM audit_logs WHERE id = ANY (v_fin_ids);
  IF v_n <> array_length(c_financial, 1) THEN
    RAISE EXCEPTION 'R4 FAILED: % of % 6-year-old money rows survived', v_n, array_length(c_financial, 1);
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE id = ANY (v_old_ids)) THEN
    RAISE EXCEPTION 'R4 FAILED: an 8-year-old money row survived';
  END IF;
  IF EXISTS (SELECT 1 FROM prune_audit_logs(true) WHERE eligible <> 0) THEN
    RAISE EXCEPTION 'R4 FAILED: rows past retention remain after an unbounded run';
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
    'prune_audit_logs(boolean, integer)', 'audit_log_retention()', 'audit_logs_storage()'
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

  -- ===== R8 ==================================================================
  v_res := test.start_new_payment_attempt(v_unpaid_reg, 'standard', 4000);
  PERFORM test.settle_registration_payment((v_res ->> 'payment_id')::bigint, true, NULL, 'fpx');
  IF (SELECT status FROM registrations WHERE id = v_unpaid_reg) <> 'confirmed' THEN
    RAISE EXCEPTION 'R8 FAILED: the retried registration was not confirmed';
  END IF;
  SELECT count(*) INTO v_n FROM audit_logs
    WHERE table_name = 'registrations' AND record_id = v_unpaid_reg::text
      AND created_at < now() - interval '30 days';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'R8 FAILED: the paid registration has % of its 2 earlier audit rows', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM prune_audit_logs(false, 2147483647) WHERE deleted > 0;
  SELECT count(*) INTO v_n FROM audit_logs
    WHERE table_name = 'registrations' AND record_id = v_unpaid_reg::text;
  IF v_n < 4 THEN
    RAISE EXCEPTION 'R8 FAILED: a prune after payment removed history (% rows left)', v_n;
  END IF;

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
