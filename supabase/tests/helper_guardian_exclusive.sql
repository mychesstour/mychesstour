-- =============================================================================
-- Regression test: a player who acts for others can't have a helper, and a
-- player who has a helper can't act for others (#834).
--
-- Covers:
--   X1  a player with a dependent can't invite a helper
--   X2  an invitation sent before the player added a dependent can't be
--       accepted afterwards, and stays open
--   X3  a player who has a helper can't add a dependent, or bring back one
--       they removed
--   X4  a player who has a helper can't accept a helper invitation from
--       someone else
--   X5  a helper may have dependents of their own, and acting for others
--       doesn't stop anyone from becoming a helper
--   X6  once the helper is gone, the player can add a dependent; once the
--       dependents are gone, the player can invite a helper and it can be
--       accepted
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_child_dob   date := ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '10 years')::date;
  v_parent      uuid;
  v_player      uuid;
  v_helper      uuid;
  v_other       uuid;
  v_inviter     uuid;
  v_res         jsonb;
  v_child       uuid;
  v_helpership  uuid;
  v_status      text;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'x-parent@test.local', 'Pat', 'Parent')
    RETURNING id INTO v_parent;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'x-player@test.local', 'Bea', 'Player')
    RETURNING id INTO v_player;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'x-helper@test.local', 'Hal', 'Helper')
    RETURNING id INTO v_helper;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'x-other@test.local', 'Otto', 'Other')
    RETURNING id INTO v_other;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'x-inviter@test.local', 'Ivy', 'Inviter')
    RETURNING id INTO v_inviter;
  INSERT INTO player_profiles (user_id) VALUES (v_parent), (v_player), (v_helper), (v_other), (v_inviter);

  v_res := create_dependent(
    p_guardian_user_id => v_parent,
    p_first_name       => 'Kid',
    p_last_name        => 'Parent',
    p_date_of_birth    => v_child_dob,
    p_relationship     => 'parent',
    p_basis            => 'minor',
    p_terms_version    => '2026-11-24'
  );
  v_child := (v_res->>'dependent_id')::uuid;

  -- ===== X1 ===============================================================
  BEGIN
    PERFORM create_helper_invitation(v_parent, 'x-helper@test.local', 'carer', repeat('1', 64));
    RAISE EXCEPTION 'X1 FAIL: a player with a dependent invited a helper';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'HELPER_HAS_DEPENDENTS%' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM helper_invitations WHERE player_user_id = v_parent) THEN
    RAISE EXCEPTION 'X1 FAIL: an invitation row was left behind';
  END IF;
  RAISE NOTICE 'X1 PASS: a player with a dependent can''t invite a helper';

  -- ===== X2 ===============================================================
  PERFORM create_helper_invitation(v_player, 'x-helper@test.local', 'carer', repeat('2', 64));
  PERFORM create_dependent(
    p_guardian_user_id => v_player,
    p_first_name       => 'Kid',
    p_last_name        => 'Player',
    p_date_of_birth    => v_child_dob,
    p_relationship     => 'parent',
    p_basis            => 'minor',
    p_terms_version    => '2026-11-24'
  );
  BEGIN
    PERFORM accept_helper_invitation(repeat('2', 64), v_helper, '2026-11-24');
    RAISE EXCEPTION 'X2 FAIL: a helper was accepted for a player with a dependent';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'HELPER_HAS_DEPENDENTS%' THEN RAISE; END IF;
  END;
  SELECT status INTO v_status FROM helper_invitations WHERE token_hash = repeat('2', 64);
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'X2 FAIL: the refused invitation is %', v_status;
  END IF;
  IF EXISTS (SELECT 1 FROM guardianships WHERE dependent_user_id = v_player) THEN
    RAISE EXCEPTION 'X2 FAIL: a helper guardianship was created';
  END IF;
  RAISE NOTICE 'X2 PASS: an earlier invitation can''t be accepted once the player has a dependent';

  -- ===== X3 ===============================================================
  v_res := create_helper_invitation(v_other, 'x-helper@test.local', 'carer', repeat('3', 64));
  v_res := accept_helper_invitation(repeat('3', 64), v_helper, '2026-11-24');
  v_helpership := (v_res->>'guardianship_id')::uuid;
  BEGIN
    PERFORM create_dependent(
      p_guardian_user_id => v_other,
      p_first_name       => 'Kid',
      p_last_name        => 'Other',
      p_date_of_birth    => v_child_dob,
      p_relationship     => 'parent',
      p_basis            => 'minor',
      p_terms_version    => '2026-11-24'
    );
    RAISE EXCEPTION 'X3 FAIL: a player with a helper added a dependent';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GUARDIAN_HAS_HELPER%' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM guardianships WHERE guardian_user_id = v_other) THEN
    RAISE EXCEPTION 'X3 FAIL: a guardianship was left behind';
  END IF;

  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_helpership;
  PERFORM create_dependent(
    p_guardian_user_id => v_other,
    p_first_name       => 'Kid',
    p_last_name        => 'Other',
    p_date_of_birth    => v_child_dob,
    p_relationship     => 'parent',
    p_basis            => 'minor',
    p_terms_version    => '2026-11-24'
  );
  v_child := (SELECT dependent_user_id FROM guardianships WHERE guardian_user_id = v_other);
  PERFORM revoke_dependent(v_other, v_child);
  UPDATE guardianships SET status = 'active', revoked_at = NULL WHERE id = v_helpership;
  BEGIN
    PERFORM create_dependent(
      p_guardian_user_id => v_other,
      p_first_name       => 'Kid',
      p_last_name        => 'Other',
      p_date_of_birth    => v_child_dob,
      p_relationship     => 'parent',
      p_basis            => 'minor',
      p_terms_version    => '2026-11-24'
    );
    RAISE EXCEPTION 'X3 FAIL: a player with a helper brought back a removed dependent';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GUARDIAN_HAS_HELPER%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'X3 PASS: a player with a helper can''t add or bring back a dependent';

  -- ===== X4 ===============================================================
  PERFORM create_helper_invitation(v_inviter, 'x-other@test.local', 'carer', repeat('4', 64));
  BEGIN
    PERFORM accept_helper_invitation(repeat('4', 64), v_other, '2026-11-24');
    RAISE EXCEPTION 'X4 FAIL: a player with a helper became someone else''s helper';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GUARDIAN_HAS_HELPER%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'X4 PASS: a player with a helper can''t help someone else';

  -- ===== X5 ===============================================================
  PERFORM create_dependent(
    p_guardian_user_id => v_helper,
    p_first_name       => 'Kid',
    p_last_name        => 'Helper',
    p_date_of_birth    => v_child_dob,
    p_relationship     => 'parent',
    p_basis            => 'minor',
    p_terms_version    => '2026-11-24'
  );
  IF (SELECT count(*) FROM guardianships WHERE guardian_user_id = v_helper AND status = 'active') <> 2 THEN
    RAISE EXCEPTION 'X5 FAIL: the helper couldn''t add a dependent of their own';
  END IF;
  RAISE NOTICE 'X5 PASS: a helper may act for others too';

  -- ===== X6 ===============================================================
  PERFORM end_helper_guardianship(v_other, v_helpership);
  PERFORM create_dependent(
    p_guardian_user_id => v_other,
    p_first_name       => 'Kid',
    p_last_name        => 'Other',
    p_date_of_birth    => v_child_dob,
    p_relationship     => 'parent',
    p_basis            => 'minor',
    p_terms_version    => '2026-11-24'
  );
  IF NOT EXISTS (SELECT 1 FROM guardianships WHERE guardian_user_id = v_other AND status = 'active') THEN
    RAISE EXCEPTION 'X6 FAIL: the player couldn''t add a dependent after their helper left';
  END IF;

  PERFORM revoke_dependent(v_player, (SELECT dependent_user_id FROM guardianships WHERE guardian_user_id = v_player));
  PERFORM create_helper_invitation(v_player, 'x-helper@test.local', 'carer', repeat('6', 64));
  v_res := accept_helper_invitation(repeat('6', 64), v_helper, '2026-11-24');
  IF NOT EXISTS (SELECT 1 FROM guardianships
                 WHERE id = (v_res->>'guardianship_id')::uuid AND status = 'active') THEN
    RAISE EXCEPTION 'X6 FAIL: the helper wasn''t accepted after the dependents were removed';
  END IF;
  RAISE NOTICE 'X6 PASS: either side can follow once the other is gone';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
