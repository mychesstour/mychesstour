-- =============================================================================
-- Regression test: avatars are stored as object paths in the owner's own
-- folder of the avatars bucket, not as URLs (#963).
--
-- Covers:
--   A1  a user's avatar_path accepts a file directly in users/{id}/ and NULL
--   A2  it refuses a full URL, another user's folder, a nested path and an
--       empty file name
--   A3  an organization's avatar_path follows the same rule under
--       organizations/{id}/
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user  uuid;
  v_other uuid;
  v_org   uuid;
  v_path  text;
  v_ok    boolean;
BEGIN
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'avatar-a@test.local', 'Avatar', 'A')
    RETURNING id INTO v_user;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'avatar-b@test.local', 'Avatar', 'B')
    RETURNING id INTO v_other;
  INSERT INTO organizations (name, entity_type) VALUES ('AVATAR ORG', 'individual') RETURNING id INTO v_org;

  -- ===== A1 ===============================================================
  UPDATE users SET avatar_path = 'users/' || v_user || '/1700000000000.png' WHERE id = v_user;
  UPDATE users SET avatar_path = NULL WHERE id = v_user;
  RAISE NOTICE 'A1 PASS — a user avatar is a file in the user''s own folder, or NULL';

  -- ===== A2 ===============================================================
  FOREACH v_path IN ARRAY ARRAY[
    'https://project.supabase.co/storage/v1/object/public/avatars/users/' || v_user || '/1.png',
    'users/' || v_other || '/1.png',
    'organizations/' || v_user || '/1.png',
    'users/' || v_user || '/nested/1.png',
    'users/' || v_user || '/'
  ] LOOP
    v_ok := false;
    BEGIN
      UPDATE users SET avatar_path = v_path WHERE id = v_user;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'A2 FAIL: users.avatar_path accepted %', v_path;
    END IF;
  END LOOP;
  RAISE NOTICE 'A2 PASS — URLs and paths outside the user''s folder are refused';

  -- ===== A3 ===============================================================
  UPDATE organizations SET avatar_path = 'organizations/' || v_org || '/1.webp' WHERE id = v_org;
  FOREACH v_path IN ARRAY ARRAY[
    'https://project.supabase.co/storage/v1/object/public/avatars/organizations/' || v_org || '/1.png',
    'users/' || v_org || '/1.png',
    'organizations/' || gen_random_uuid() || '/1.png'
  ] LOOP
    v_ok := false;
    BEGIN
      UPDATE organizations SET avatar_path = v_path WHERE id = v_org;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'A3 FAIL: organizations.avatar_path accepted %', v_path;
    END IF;
  END LOOP;
  RAISE NOTICE 'A3 PASS — an organization avatar is a file in its own folder';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
