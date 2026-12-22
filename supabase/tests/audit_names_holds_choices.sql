-- =============================================================================
-- Regression test: registered names, document holds and reschedule choices
-- are audited and never pruned (#962).
--
-- Covers:
--   N1  each table has an audit_trail trigger keyed by the right column
--   N2  writing a registered name and a document hold leaves audit rows keyed
--       by the organization, with the earlier value kept on an update
--   N3  none of the three is in audit_log_retention(), so nothing prunes them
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
  v_table text;
  v_key   text;
  v_args  text;
BEGIN
  -- ===== N1 ===============================================================
  FOR v_table, v_key IN VALUES
    ('organization_registered_names', 'organization_id'),
    ('organization_document_holds', 'organization_id'),
    ('tournament_reschedule_responses', 'registration_id')
  LOOP
    SELECT encode(t.tgargs, 'escape') INTO v_args
      FROM pg_trigger t
     WHERE t.tgrelid = v_table::regclass AND t.tgname = 'audit_trail';
    IF v_args IS NULL OR v_args <> v_key || '\000' THEN
      RAISE EXCEPTION 'N1 FAIL: % audit trigger args are %', v_table, v_args;
    END IF;
  END LOOP;
  RAISE NOTICE 'N1 PASS — the three tables are audited, keyed by the right column';

  -- ===== N2 ===============================================================
  INSERT INTO organizations (name, entity_type) VALUES ('AUDIT NAMES ORG', 'individual') RETURNING id INTO v_org;
  INSERT INTO organization_registered_names (organization_id, registered_name)
    VALUES (v_org, 'Audit Names Sdn Bhd');
  UPDATE organization_registered_names SET registered_name = 'Audit Names Berhad'
   WHERE organization_id = v_org;
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
     WHERE table_name = 'organization_registered_names' AND action = 'UPDATE'
       AND record_id = v_org::text
       AND old_data ->> 'registered_name' = 'Audit Names Sdn Bhd'
       AND new_data ->> 'registered_name' = 'Audit Names Berhad'
  ) THEN
    RAISE EXCEPTION 'N2 FAIL: the registered-name change left no audit row';
  END IF;
  INSERT INTO organization_document_holds (organization_id, reason)
    VALUES (v_org, 'Outstanding claw-back');
  DELETE FROM organization_document_holds WHERE organization_id = v_org;
  IF (SELECT count(*) FROM audit_logs
       WHERE table_name = 'organization_document_holds' AND record_id = v_org::text
         AND action IN ('INSERT', 'DELETE')) <> 2 THEN
    RAISE EXCEPTION 'N2 FAIL: placing and lifting a hold didn''t both leave audit rows';
  END IF;
  RAISE NOTICE 'N2 PASS — name and hold changes are audited by organization';

  -- ===== N3 ===============================================================
  IF EXISTS (
    SELECT 1 FROM audit_log_retention()
     WHERE audited_table IN ('organization_registered_names',
                             'organization_document_holds',
                             'tournament_reschedule_responses')
  ) THEN
    RAISE EXCEPTION 'N3 FAIL: one of the tables has a retention period';
  END IF;
  RAISE NOTICE 'N3 PASS — their audit rows are never pruned';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
