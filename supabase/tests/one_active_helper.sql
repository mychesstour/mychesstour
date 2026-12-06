-- =============================================================================
-- Regression test: a player has at most one active helper (#867).
--
-- Covers:
--   O1  with two invitations out, accepting one revokes the other, which can
--       then no longer be accepted
--   O2  a player who has a helper can't invite anyone else, and no invitation
--       row is left; inviting the current helper again still says
--       HELPER_ALREADY_ACTIVE
--   O3  the index refuses a second active helper row, inserted or
--       reactivated, even past the functions
--   O4  an invitation still pending when the player gets a helper can't be
--       accepted, and stays pending
--   O5  once the helper is removed, the player can invite and accept another
--   O6  a guardianship established another way (guardian_attestation)
--       doesn't count: the player can still have one helper
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_player     uuid;
  v_attested   uuid;
  v_helper     uuid;
  v_second     uuid;
  v_third      uuid;
  v_res        jsonb;
  v_helpership uuid;
  v_extra      uuid;
  v_status     text;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'o-player@test.local', 'Bea', 'Player')
    RETURNING id INTO v_player;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'o-attested@test.local', 'Ada', 'Attested')
    RETURNING id INTO v_attested;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'o-helper@test.local', 'Hal', 'Helper')
    RETURNING id INTO v_helper;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'o-second@test.local', 'Sam', 'Second')
    RETURNING id INTO v_second;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'o-third@test.local', 'Tia', 'Third')
    RETURNING id INTO v_third;
  INSERT INTO player_profiles (user_id)
    VALUES (v_player), (v_attested), (v_helper), (v_second), (v_third);

  -- ===== O1 ===============================================================
  PERFORM create_helper_invitation(v_player, 'o-helper@test.local', 'carer', repeat('1', 64));
  PERFORM create_helper_invitation(v_player, 'o-second@test.local', 'coach', repeat('2', 64));
  v_res := accept_helper_invitation(repeat('1', 64), v_helper, '2026-11-24');
  v_helpership := (v_res->>'guardianship_id')::uuid;

  SELECT status INTO v_status FROM helper_invitations WHERE token_hash = repeat('2', 64);
  IF v_status <> 'revoked' THEN
    RAISE EXCEPTION 'O1 FAIL: the other invitation is %', v_status;
  END IF;
  IF EXISTS (SELECT 1 FROM helper_invitations
             WHERE token_hash = repeat('2', 64)
               AND (responded_at IS NULL OR responded_by IS NOT NULL)) THEN
    RAISE EXCEPTION 'O1 FAIL: the revoked invitation should say when, and no one as responder';
  END IF;
  BEGIN
    PERFORM accept_helper_invitation(repeat('2', 64), v_second, '2026-11-24');
    RAISE EXCEPTION 'O1 FAIL: a second helper accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'INVITATION_CLOSED%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'O1 PASS: accepting one invitation closes the player''s others';

  -- ===== O2 ===============================================================
  BEGIN
    PERFORM create_helper_invitation(v_player, 'o-third@test.local', 'carer', repeat('3', 64));
    RAISE EXCEPTION 'O2 FAIL: a player with a helper invited another';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PLAYER_HAS_HELPER%' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM helper_invitations WHERE token_hash = repeat('3', 64)) THEN
    RAISE EXCEPTION 'O2 FAIL: an invitation row was left behind';
  END IF;
  BEGIN
    PERFORM create_helper_invitation(v_player, 'o-helper@test.local', 'carer', repeat('3', 64));
    RAISE EXCEPTION 'O2 FAIL: re-invited the current helper';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'HELPER_ALREADY_ACTIVE%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'O2 PASS: a player with a helper can''t invite another';

  -- ===== O3 ===============================================================
  BEGIN
    INSERT INTO guardianships (guardian_user_id, dependent_user_id, relationship, basis,
                               authorisation_method, terms_version, terms_accepted_at)
      VALUES (v_third, v_player, 'carer', 'authorised', 'player_invite', '2026-11-24', now());
    RAISE EXCEPTION 'O3 FAIL: a second active helper row was inserted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_helpership;
  INSERT INTO guardianships (guardian_user_id, dependent_user_id, relationship, basis,
                             authorisation_method, terms_version, terms_accepted_at)
    VALUES (v_third, v_player, 'carer', 'authorised', 'player_invite', '2026-11-24', now())
    RETURNING id INTO v_extra;
  BEGIN
    UPDATE guardianships SET status = 'active', revoked_at = NULL WHERE id = v_helpership;
    RAISE EXCEPTION 'O3 FAIL: a revoked helper was reactivated beside another';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'O3 PASS: the index allows one active helper per player';

  -- ===== O4 ===============================================================
  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_extra;
  PERFORM create_helper_invitation(v_player, 'o-second@test.local', 'coach', repeat('4', 64));
  UPDATE guardianships SET status = 'active', revoked_at = NULL WHERE id = v_extra;
  BEGIN
    PERFORM accept_helper_invitation(repeat('4', 64), v_second, '2026-11-24');
    RAISE EXCEPTION 'O4 FAIL: an invitation was accepted while the player had a helper';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'PLAYER_HAS_HELPER%' THEN RAISE; END IF;
  END;
  SELECT status INTO v_status FROM helper_invitations WHERE token_hash = repeat('4', 64);
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'O4 FAIL: the refused invitation is %', v_status;
  END IF;
  IF EXISTS (SELECT 1 FROM guardianships
             WHERE guardian_user_id = v_second AND dependent_user_id = v_player) THEN
    RAISE EXCEPTION 'O4 FAIL: a guardianship was created';
  END IF;
  RAISE NOTICE 'O4 PASS: a pending invitation can''t be accepted once the player has a helper';

  -- ===== O5 ===============================================================
  PERFORM end_helper_guardianship(v_player, v_extra);
  v_res := accept_helper_invitation(repeat('4', 64), v_second, '2026-11-24');
  IF NOT EXISTS (SELECT 1 FROM guardianships
                 WHERE id = (v_res->>'guardianship_id')::uuid AND status = 'active') THEN
    RAISE EXCEPTION 'O5 FAIL: the new helper wasn''t accepted';
  END IF;
  PERFORM end_helper_guardianship(v_player, (v_res->>'guardianship_id')::uuid);
  PERFORM create_helper_invitation(v_player, 'o-helper@test.local', 'carer', repeat('5', 64));
  v_res := accept_helper_invitation(repeat('5', 64), v_helper, '2026-12-01');
  IF (v_res->>'guardianship_id')::uuid <> v_helpership THEN
    RAISE EXCEPTION 'O5 FAIL: the earlier helper''s row wasn''t reactivated';
  END IF;
  RAISE NOTICE 'O5 PASS: after removing a helper the player can have another';

  -- ===== O6 ===============================================================
  INSERT INTO guardianships (guardian_user_id, dependent_user_id, relationship, basis,
                             authorisation_method, terms_version, terms_accepted_at)
    VALUES (v_third, v_attested, 'coach', 'authorised', 'guardian_attestation', '2026-11-24', now());
  PERFORM create_helper_invitation(v_attested, 'o-second@test.local', 'carer', repeat('6', 64));
  v_res := accept_helper_invitation(repeat('6', 64), v_second, '2026-11-24');
  IF (SELECT count(*) FROM guardianships
      WHERE dependent_user_id = v_attested AND status = 'active') <> 2 THEN
    RAISE EXCEPTION 'O6 FAIL: an attested guardianship blocked a helper';
  END IF;
  RAISE NOTICE 'O6 PASS: only player_invite guardianships count';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
