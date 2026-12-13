-- =============================================================================
-- Regression test: organization memberships carry organization-scope roles,
-- and an organization with members has exactly one owner (#960).
--
-- Covers:
--   O1  a membership or invitation can't carry the global platform_admin role
--   O2  removing or demoting the last owner while members remain is refused
--   O3  a second owner is refused
--   O4  a transfer that swaps owner and admin in one transaction is allowed
--   O5  removing every member at once is allowed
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
  v_member_role smallint := (SELECT id FROM roles WHERE name = 'member');
  v_global_role smallint := (SELECT id FROM roles WHERE name = 'platform_admin');
  v_owner  uuid;
  v_admin  uuid;
  v_member uuid;
  v_org    uuid;
  v_ok     boolean;
  v_msg    text;
BEGIN
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'own-owner@test.local', 'Olu', 'Owner')
    RETURNING id INTO v_owner;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'own-admin@test.local', 'Ada', 'Admin')
    RETURNING id INTO v_admin;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'own-member@test.local', 'Mo', 'Member')
    RETURNING id INTO v_member;
  INSERT INTO organizations (name, entity_type) VALUES ('OWNER ORG', 'individual') RETURNING id INTO v_org;
  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES
    (v_org, v_owner, v_owner_role),
    (v_org, v_admin, v_admin_role),
    (v_org, v_member, v_member_role);
  SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  SET CONSTRAINTS enforce_single_owner DEFERRED;

  -- ===== O1 ===============================================================
  v_ok := false;
  BEGIN
    UPDATE organization_memberships SET role_id = v_global_role
     WHERE organization_id = v_org AND user_id = v_member;
  EXCEPTION WHEN foreign_key_violation THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'O1 FAIL: a membership took the platform_admin role';
  END IF;
  v_ok := false;
  BEGIN
    UPDATE organization_memberships SET role_scope = 'global'
     WHERE organization_id = v_org AND user_id = v_member;
  EXCEPTION WHEN check_violation THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'O1 FAIL: a membership took a global role scope';
  END IF;
  v_ok := false;
  BEGIN
    INSERT INTO organization_invitations (organization_id, email, role_id, token_hash, expires_at)
      VALUES (v_org, 'invitee@test.local', v_global_role, 'hash-o1', now() + interval '7 days');
  EXCEPTION WHEN foreign_key_violation THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'O1 FAIL: an invitation offered the platform_admin role';
  END IF;
  RAISE NOTICE 'O1 PASS — memberships and invitations take organization roles only';

  -- ===== O2 ===============================================================
  v_msg := NULL;
  BEGIN
    DELETE FROM organization_memberships WHERE organization_id = v_org AND user_id = v_owner;
    SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS enforce_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_OWNER_REQUIRED:%' THEN
    RAISE EXCEPTION 'O2 FAIL: removing the last owner gave %', v_msg;
  END IF;
  v_msg := NULL;
  BEGIN
    UPDATE organization_memberships SET role_id = v_admin_role
     WHERE organization_id = v_org AND user_id = v_owner;
    SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS enforce_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_OWNER_REQUIRED:%' THEN
    RAISE EXCEPTION 'O2 FAIL: demoting the last owner gave %', v_msg;
  END IF;
  v_msg := NULL;
  BEGIN
    DELETE FROM users WHERE id = v_owner;
    SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS enforce_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_OWNER_REQUIRED:%' THEN
    RAISE EXCEPTION 'O2 FAIL: deleting the owner''s account gave %', v_msg;
  END IF;
  RAISE NOTICE 'O2 PASS — the last owner can''t be removed, demoted or deleted';

  -- ===== O3 ===============================================================
  v_msg := NULL;
  BEGIN
    UPDATE organization_memberships SET role_id = v_owner_role
     WHERE organization_id = v_org AND user_id = v_admin;
    SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  EXCEPTION WHEN raise_exception THEN
    v_msg := SQLERRM;
  END;
  SET CONSTRAINTS enforce_single_owner DEFERRED;
  IF v_msg IS NULL OR v_msg NOT LIKE 'ORG_SINGLE_OWNER:%' THEN
    RAISE EXCEPTION 'O3 FAIL: a second owner gave %', v_msg;
  END IF;
  RAISE NOTICE 'O3 PASS — a second owner is refused';

  -- ===== O4 ===============================================================
  UPDATE organization_memberships SET role_id = v_owner_role
   WHERE organization_id = v_org AND user_id = v_admin;
  UPDATE organization_memberships SET role_id = v_admin_role
   WHERE organization_id = v_org AND user_id = v_owner;
  SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  SET CONSTRAINTS enforce_single_owner DEFERRED;
  IF (SELECT role_id FROM organization_memberships
       WHERE organization_id = v_org AND user_id = v_admin) <> v_owner_role THEN
    RAISE EXCEPTION 'O4 FAIL: the transfer did not stick';
  END IF;
  RAISE NOTICE 'O4 PASS — owner and admin swap inside one transaction';

  -- ===== O5 ===============================================================
  DELETE FROM organization_memberships WHERE organization_id = v_org;
  SET CONSTRAINTS enforce_single_owner IMMEDIATE;
  RAISE NOTICE 'O5 PASS — an organization can be emptied of members';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
