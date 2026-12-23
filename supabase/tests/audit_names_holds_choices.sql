-- =============================================================================
-- Regression test: registered names and reschedule choices are audited, and
-- how long that is kept (#962, revised in #1093/#1095/#1110).
--
-- The registered name moved onto organization_applications (#1095), and
-- organization_document_holds went with the revised retention rules (#1098),
-- so this covers the application and tournament_reschedule_responses.
--
-- Covers:
--   N1  each table has an audit_trail trigger keyed by the right column
--   N2  an application's registered name can't be rewritten; a new name is
--       a new application, and both are audited, so every name an
--       organization applied under is kept
--   N3  an application's history is kept 1 year (the application itself
--       stays); a reschedule choice, which can end in a refund, 7 years
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org   uuid;
  v_app   integer;
  v_err   text;
  v_table text;
  v_key   text;
  v_args  text;
BEGIN
  -- ===== N1 ===============================================================
  FOR v_table, v_key IN VALUES
    ('organization_applications', ''),
    ('tournament_reschedule_responses', 'registration_id\000')
  LOOP
    SELECT encode(t.tgargs, 'escape') INTO v_args
      FROM pg_trigger t
     WHERE t.tgrelid = v_table::regclass AND t.tgname = 'audit_trail';
    IF v_args IS DISTINCT FROM v_key THEN
      RAISE EXCEPTION 'N1 FAIL: % audit trigger args are %', v_table, v_args;
    END IF;
  END LOOP;
  RAISE NOTICE 'N1 PASS — both tables are audited, keyed by the right column';

  -- ===== N2 ===============================================================
  v_org := test.organization('AUDIT NAMES ORG', false);
  INSERT INTO organization_applications (organization_id, registered_name, entity_type, registration_number)
    VALUES (v_org, 'Audit Names Sdn Bhd', 'company', '202601000001')
    RETURNING id INTO v_app;
  BEGIN
    UPDATE organization_applications SET registered_name = 'Audit Names Berhad'
     WHERE id = v_app;
    v_err := 'none';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  IF v_err NOT LIKE 'APPLICATION_IMMUTABLE:%' THEN
    RAISE EXCEPTION 'N2 FAIL: an application''s registered name was rewritten (%)', v_err;
  END IF;
  UPDATE organization_applications
     SET status = 'rejected', reviewed_at = now(), review_note = 'Name mismatch'
   WHERE id = v_app;
  INSERT INTO organization_applications (organization_id, registered_name, entity_type, registration_number)
    VALUES (v_org, 'Audit Names Berhad', 'company', '202601000001');
  IF (SELECT count(*) FROM audit_logs
       WHERE table_name = 'organization_applications' AND action = 'INSERT'
         AND new_data ->> 'organization_id' = v_org::text
         AND new_data ->> 'registered_name' IN ('Audit Names Sdn Bhd', 'Audit Names Berhad')) <> 2 THEN
    RAISE EXCEPTION 'N2 FAIL: the two applications'' names were not both audited';
  END IF;
  RAISE NOTICE 'N2 PASS — every registered name applied under is kept and audited';

  -- ===== N3 ===============================================================
  IF NOT EXISTS (SELECT 1 FROM audit_log_retention()
                  WHERE audited_table = 'organization_applications' AND keep_for = interval '1 year')
     OR NOT EXISTS (SELECT 1 FROM audit_log_retention()
                     WHERE audited_table = 'tournament_reschedule_responses' AND keep_for = interval '7 years') THEN
    RAISE EXCEPTION 'N3 FAIL: applications should be kept 1 year and reschedule choices 7';
  END IF;
  RAISE NOTICE 'N3 PASS — applications are kept 1 year; a choice that can end in a refund, 7';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
