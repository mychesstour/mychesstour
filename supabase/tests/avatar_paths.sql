-- =============================================================================
-- Regression test: avatars are stored as object paths in the owner's own
-- folder of the avatars bucket, not as URLs (#963).
--
-- Covers:
--   A1  a player's avatar_path accepts a file directly in players/{id}/ and
--       NULL (#1082 moved avatars from users to players)
--   A2  it refuses a full URL, another player's folder, the old users/ folder,
--       a nested path and an empty file name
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
  v_player       uuid;
  v_other_player uuid;
  v_org   uuid;
  v_path  text;
  v_ok    boolean;
BEGIN
  v_user := test.account('avatar-a@test.local', 'Avatar', 'A', gen_random_uuid());
  v_other := test.account('avatar-b@test.local', 'Avatar', 'B', gen_random_uuid());
  v_org := test.organization('AVATAR ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  SELECT id INTO STRICT v_player FROM players WHERE user_id = v_user;
  SELECT id INTO STRICT v_other_player FROM players WHERE user_id = v_other;

  -- ===== A1 ===============================================================
  UPDATE players SET avatar_path = 'players/' || v_player || '/1700000000000.png' WHERE id = v_player;
  UPDATE players SET avatar_path = NULL WHERE id = v_player;
  RAISE NOTICE 'A1 PASS — a player avatar is a file in the player''s own folder, or NULL';

  -- ===== A2 ===============================================================
  FOREACH v_path IN ARRAY ARRAY[
    'https://project.supabase.co/storage/v1/object/public/avatars/players/' || v_player || '/1.png',
    'players/' || v_other_player || '/1.png',
    'users/' || v_user || '/1.png',
    'organizations/' || v_player || '/1.png',
    'players/' || v_player || '/nested/1.png',
    'players/' || v_player || '/'
  ] LOOP
    v_ok := false;
    BEGIN
      UPDATE players SET avatar_path = v_path WHERE id = v_player;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'A2 FAIL: players.avatar_path accepted %', v_path;
    END IF;
  END LOOP;
  RAISE NOTICE 'A2 PASS — URLs and paths outside the player''s folder are refused';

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
