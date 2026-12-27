-- =============================================================================
-- Regression test: organizations (#1092).
--
-- Covers:
--   O1  an approved organization has a slug and one under review has none;
--       the slug is lower-case words joined by hyphens, is never 'apply', and
--       is unique
--   O2  a name is unique, whatever its case, among live approved
--       organizations; organizations under review, and deleted ones, may
--       share it; assert_org_name_available agrees and can skip the
--       organization being renamed
--   O3  links is an array, phone is E.164, and the avatar sits directly in
--       the organization's own folder
--   O4  reads: anyone sees approved organizations, not ones under review or
--       soft-deleted; an admin holding platform.organization.read sees every
--       one;
--       clients write nothing and can't call assert_org_name_available
--   O5  the creator's account going clears created_by
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_auth uuid := gen_random_uuid();
  v_owner      uuid;
  v_admin      uuid;
  v_approved   uuid;
  v_pending    uuid;
  v_pending2   uuid;
  v_count      integer;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  v_owner := test.account('org.owner@gmail.com', 'Olive', 'Owner', v_owner_auth);
  v_admin := test.admin();
  v_approved := test.organization('Penang Chess Club', true, v_owner);
  v_pending := test.organization('Kedah Chess Club', false, v_owner);

  -- ===== O1 ===============================================================
  BEGIN
    UPDATE organizations SET slug = NULL WHERE id = v_approved;
    RAISE EXCEPTION 'O1 FAIL: an approved organization lost its slug';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_approved_slug%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organizations SET slug = 'kedah-chess-club' WHERE id = v_pending;
    RAISE EXCEPTION 'O1 FAIL: an organization under review got a slug';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_approved_slug%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organizations SET slug = 'Penang_Chess' WHERE id = v_approved;
    RAISE EXCEPTION 'O1 FAIL: a slug with capitals and an underscore';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_slug_format%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organizations SET slug = 'apply' WHERE id = v_approved;
    RAISE EXCEPTION 'O1 FAIL: the slug apply, taken by /organizations/apply';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_slug_format%' THEN RAISE; END IF;
  END;
  UPDATE organizations SET slug = 'penang-chess-club' WHERE id = v_approved;
  BEGIN
    UPDATE organizations SET slug = 'penang-chess-club', approved_at = now() WHERE id = v_pending;
    RAISE EXCEPTION 'O1 FAIL: two organizations with one slug';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_organizations_slug%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'O1 PASS: slugs belong to approved organizations, well formed and unique';

  -- ===== O2 ===============================================================
  v_pending2 := test.organization('PENANG chess club', false);
  BEGIN
    UPDATE organizations SET approved_at = now(), slug = 'penang-chess-club-2' WHERE id = v_pending2;
    RAISE EXCEPTION 'O2 FAIL: two live approved organizations share a name';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_organizations_name_active%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM assert_org_name_available('penang chess CLUB');
    RAISE EXCEPTION 'O2 FAIL: assert_org_name_available let a taken name through';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NAME_TAKEN%' THEN RAISE; END IF;
  END;
  PERFORM assert_org_name_available('Penang Chess Club', v_approved);
  PERFORM assert_org_name_available('Kedah Chess Club');

  UPDATE organizations SET deleted_at = now() WHERE id = v_approved;
  UPDATE organizations SET approved_at = now(), slug = 'penang-chess-club-2' WHERE id = v_pending2;
  PERFORM assert_org_name_available('Kedah Chess Club');
  RAISE NOTICE 'O2 PASS: a name is held only by a live approved organization';

  -- ===== O3 ===============================================================
  BEGIN
    UPDATE organizations SET links = '{"web": "https://x.test"}' WHERE id = v_pending;
    RAISE EXCEPTION 'O3 FAIL: links as an object';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_links_array%' THEN RAISE; END IF;
  END;
  UPDATE organizations SET links = '["https://x.test"]' WHERE id = v_pending;
  BEGIN
    UPDATE organizations SET phone = '012-3456789' WHERE id = v_pending;
    RAISE EXCEPTION 'O3 FAIL: a phone number that isn''t E.164';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_phone_e164%' THEN RAISE; END IF;
  END;
  UPDATE organizations SET phone = '+60123456789' WHERE id = v_pending;
  BEGIN
    UPDATE organizations SET avatar_path = 'organizations/' || v_approved || '/logo.png' WHERE id = v_pending;
    RAISE EXCEPTION 'O3 FAIL: an avatar in another organization''s folder';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_avatar_path_own_folder%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organizations SET avatar_path = 'organizations/' || v_pending || '/a/logo.png' WHERE id = v_pending;
    RAISE EXCEPTION 'O3 FAIL: an avatar in a subfolder';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizations_avatar_path_own_folder%' THEN RAISE; END IF;
  END;
  UPDATE organizations SET avatar_path = 'organizations/' || v_pending || '/logo.png' WHERE id = v_pending;
  RAISE NOTICE 'O3 PASS: links, phone and avatar path are checked';

  -- ===== O4 ===============================================================
  -- v_approved is soft-deleted by now, so the public sees v_pending2 only.
  IF (SELECT deleted_at FROM organizations WHERE id = v_approved) IS NULL THEN
    RAISE EXCEPTION 'O4 FAIL: the fixture is not soft-deleted';
  END IF;
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_count FROM organizations WHERE id IN (v_approved, v_pending, v_pending2);
  RESET ROLE;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'O4 FAIL: the public sees % organizations, not the 1 live approved one', v_count;
  END IF;
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_count FROM organizations WHERE id IN (v_approved, v_pending);
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'O4 FAIL: the public sees an organization under review or a soft-deleted one';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organizations WHERE id IN (v_approved, v_pending, v_pending2);
  RESET ROLE;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'O4 FAIL: the admin sees % of 3 organizations', v_count;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner_auth, 'role', 'authenticated')::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO organizations (name) VALUES ('Client Org');
    RAISE EXCEPTION 'O4 FAIL: a client created an organization';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM assert_org_name_available('Anything');
    RAISE EXCEPTION 'O4 FAIL: a client called assert_org_name_available';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'O4 PASS: live approved organizations are public, admins see all, clients write nothing';

  -- ===== O5 ===============================================================
  DELETE FROM auth.users WHERE id = v_owner_auth;
  IF EXISTS (SELECT 1 FROM organizations WHERE id IN (v_approved, v_pending) AND created_by IS NOT NULL)
     OR (SELECT count(*) FROM organizations WHERE id IN (v_approved, v_pending)) <> 2 THEN
    RAISE EXCEPTION 'O5 FAIL: the creator''s account going should only clear created_by';
  END IF;
  RAISE NOTICE 'O5 PASS: organizations outlive their creator''s account';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
