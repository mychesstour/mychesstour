-- =============================================================================
-- Regression test: an organization with staff has exactly one owner (#960),
-- through trg_organization_staff_single_owner (#1099).
--
-- Covers:
--   O2  removing or demoting the last owner while members remain is refused
--   O3  a second owner is refused
--   O4  a transfer that swaps owner and admin in one transaction is allowed
--   O5  removing every member at once is allowed
--
-- Staff rows and invitations no longer stop a global role in the database
-- (#1099): the routes that add staff offer organization roles only.
--
-- The owner check is DEFERRABLE INITIALLY DEFERRED, so each case forces it
-- with SET CONSTRAINTS ... IMMEDIATE inside a subtransaction.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_role  smallint := (SELECT id FROM roles WHERE name = 'owner');
  v_admin_role  smallint := (SELECT id FROM roles WHERE name = 'admin');
  v_owner  uuid;
  v_admin  uuid;
  v_admin2 uuid;
  v_org    uuid;
  v_ok     boolean;
  v_msg    text;
BEGIN
  v_owner := test.account('own-owner@test.local', 'Olu', 'Owner', gen_random_uuid());
  v_admin := test.account('own-admin@test.local', 'Ada', 'Admin', gen_random_uuid());
  v_admin2 := test.account('own-admin2@test.local', 'Abu', 'Admin', gen_random_uuid());
  v_org := test.organization('OWNER ORG');
  INSERT INTO organization_staff (organization_id, user_id, role_id) VALUES
    (v_org, v_owner, v_owner_role),
    (v_org, v_admin, v_admin_role),
    (v_org, v_admin2, v_admin_role);
  SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  SET CONSTRAINTS trg_organization_staff_single_owner DEFERRED;

  -- ===== O2 ===============================================================
  v_msg := NULL;
  BEGIN
    DELETE FROM organization_staff WHERE organization_id = v_org AND user_id = v_owner;
    SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS trg_organization_staff_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_OWNER_REQUIRED:%' THEN
    RAISE EXCEPTION 'O2 FAIL: removing the last owner gave %', v_msg;
  END IF;
  v_msg := NULL;
  BEGIN
    UPDATE organization_staff SET role_id = v_admin_role
     WHERE organization_id = v_org AND user_id = v_owner;
    SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS trg_organization_staff_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_OWNER_REQUIRED:%' THEN
    RAISE EXCEPTION 'O2 FAIL: demoting the last owner gave %', v_msg;
  END IF;
  v_msg := NULL;
  BEGIN
    DELETE FROM users WHERE id = v_owner;
    SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS trg_organization_staff_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_OWNER_REQUIRED:%' THEN
    RAISE EXCEPTION 'O2 FAIL: deleting the owner''s account gave %', v_msg;
  END IF;
  RAISE NOTICE 'O2 PASS — the last owner can''t be removed, demoted or deleted';

  -- ===== O3 ===============================================================
  v_msg := NULL;
  BEGIN
    UPDATE organization_staff SET role_id = v_owner_role
     WHERE organization_id = v_org AND user_id = v_admin;
    SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS trg_organization_staff_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_SINGLE_OWNER:%' THEN
    RAISE EXCEPTION 'O3 FAIL: a second owner gave %', v_msg;
  END IF;
  RAISE NOTICE 'O3 PASS — a second owner is refused';

  -- ===== O4 ===============================================================
  UPDATE organization_staff SET role_id = v_owner_role
   WHERE organization_id = v_org AND user_id = v_admin;
  UPDATE organization_staff SET role_id = v_admin_role
   WHERE organization_id = v_org AND user_id = v_owner;
  SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  SET CONSTRAINTS trg_organization_staff_single_owner DEFERRED;
  IF (SELECT role_id FROM organization_staff
       WHERE organization_id = v_org AND user_id = v_admin) <> v_owner_role THEN
    RAISE EXCEPTION 'O4 FAIL: the transfer did not stick';
  END IF;
  RAISE NOTICE 'O4 PASS — owner and admin swap inside one transaction';

  -- ===== O5 ===============================================================
  DELETE FROM organization_staff WHERE organization_id = v_org;
  SET CONSTRAINTS trg_organization_staff_single_owner IMMEDIATE;
  RAISE NOTICE 'O5 PASS — an organization can be emptied of members';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
