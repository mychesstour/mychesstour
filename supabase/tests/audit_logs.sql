-- =============================================================================
-- Regression test: audit_logs and its triggers (#1093).
--
-- Covers:
--   L1  the tables before audit_logs in the stack carry an audit_trail
--       trigger, keyed by the right column: users, user_global_roles
--       (user_id), players, player_details (player_id), oku_verifications
--       (player_id), guardianships, helper_invitations, account_handover,
--       profile_claim_requests, organizations
--   L2  the trigger finds the organization from the row: an organizations
--       row is its own organization, a row with organization_id uses it, and
--       a row about a person carries none
--   L3  reads: an account sees the audit rows of its own users, players and
--       player_details rows and nothing else; an admin holding
--       platform.audit_log.read sees every row; clients write nothing
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_ana_auth uuid := gen_random_uuid();
  v_ben_auth uuid := gen_random_uuid();
  v_ana      uuid;
  v_ben      uuid;
  v_admin    uuid;
  v_org      uuid;
  v_bank     uuid;
  v_table    text;
  v_key      text;
  v_args     text;
  v_count    integer;
  v_org_id   uuid;
BEGIN
  -- ===== L1 ===============================================================
  FOR v_table, v_key IN VALUES
    ('users', ''),
    ('user_global_roles', 'user_id'),
    ('players', ''),
    ('player_details', 'player_id'),
    ('player_national_rating_ids', 'player_id'),
    ('oku_verifications', 'player_id'),
    ('guardianships', ''),
    ('helper_invitations', ''),
    ('account_handover', ''),
    ('profile_claim_requests', ''),
    ('organizations', '')
  LOOP
    SELECT encode(t.tgargs, 'escape') INTO v_args
      FROM pg_trigger t
     WHERE t.tgrelid = v_table::regclass AND t.tgname = 'audit_trail';
    v_key := CASE WHEN v_key = '' THEN '' ELSE v_key || '\000' END;
    IF v_args IS NULL OR v_args <> v_key THEN
      RAISE EXCEPTION 'L1 FAIL: % audit trigger args are %', v_table, v_args;
    END IF;
  END LOOP;
  RAISE NOTICE 'L1 PASS: the earlier tables are audited, keyed by the right column';

  -- ---- fixtures ------------------------------------------------------------
  v_ana := test.account('audit.ana@gmail.com', 'Ana', 'Audit', v_ana_auth);
  v_ben := test.account('audit.ben@gmail.com', 'Ben', 'Audit', v_ben_auth);
  v_admin := test.admin();
  v_org := test.organization('AUDIT LOGS ORG');
  INSERT INTO organization_bank_accounts (
    organization_id, bank_name, bank_code, account_holder, account_number
  ) VALUES (v_org, 'Maybank', 'MBBEMYKL', 'AUDIT LOGS ORG', '1234567890')
  RETURNING id INTO v_bank;

  -- ===== L2 ===============================================================
  SELECT organization_id INTO v_org_id FROM audit_logs
   WHERE table_name = 'organizations' AND record_id = v_org::text AND action = 'INSERT';
  IF v_org_id IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'L2 FAIL: an organizations row was logged under %', v_org_id;
  END IF;
  SELECT organization_id INTO v_org_id FROM audit_logs
   WHERE table_name = 'organization_bank_accounts' AND record_id = v_bank::text AND action = 'INSERT';
  IF v_org_id IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'L2 FAIL: a row with organization_id was logged under %', v_org_id;
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs
              WHERE table_name IN ('users', 'players', 'player_details', 'player_national_rating_ids')
                AND record_id IN (v_ana::text, test.pid(v_ana)::text)
                AND organization_id IS NOT NULL) THEN
    RAISE EXCEPTION 'L2 FAIL: a person''s row was logged under an organization';
  END IF;
  RAISE NOTICE 'L2 PASS: the organization comes from the row';

  -- ===== L3 ===============================================================
  UPDATE players SET nationality = 'MY' WHERE id = test.pid(v_ana);
  UPDATE player_details SET date_of_birth = DATE '1990-02-02' WHERE player_id = test.pid(v_ana);
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id) VALUES (test.pid(v_ana), 'MY', 930000001);
  UPDATE users SET locale = 'ms' WHERE id = v_ana;
  UPDATE players SET nationality = 'MY' WHERE id = test.pid(v_ben);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_ana_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM audit_logs
   WHERE (table_name = 'users' AND record_id = v_ana::text)
      OR (table_name IN ('players', 'player_details', 'player_national_rating_ids') AND record_id = test.pid(v_ana)::text);
  RESET ROLE;
  IF v_count < 3 THEN
    RAISE EXCEPTION 'L3 FAIL: Ana sees % of her own audit rows', v_count;
  END IF;
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM audit_logs
   WHERE record_id IN (v_ben::text, test.pid(v_ben)::text, v_org::text, v_bank::text);
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'L3 FAIL: Ana sees % audit rows that aren''t hers', v_count;
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO audit_logs (table_name, record_id, action) VALUES ('users', v_ana::text, 'UPDATE');
    RAISE EXCEPTION 'L3 FAIL: a client wrote an audit row';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM audit_logs
   WHERE record_id IN (v_ben::text, test.pid(v_ben)::text, v_org::text, v_bank::text);
  RESET ROLE;
  IF v_count < 4 THEN
    RAISE EXCEPTION 'L3 FAIL: the admin sees only % of the other rows', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'L3 PASS: an account reads its own history, admins read all, clients write nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
