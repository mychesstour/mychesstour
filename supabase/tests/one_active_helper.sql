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
--       counts too: a dependent has one active guardianship of any method
--       (uq_guardianships_one_active, #1087)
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
  v_player := test.account('o-player@test.local', 'Bea', 'Player', gen_random_uuid());
  v_attested := test.account('o-attested@test.local', 'Ada', 'Attested', gen_random_uuid());
  v_helper := test.account('o-helper@test.local', 'Hal', 'Helper', gen_random_uuid());
  v_second := test.account('o-second@test.local', 'Sam', 'Second', gen_random_uuid());
  v_third := test.account('o-third@test.local', 'Tia', 'Third', gen_random_uuid());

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
               AND (revoked_at IS NULL OR responded_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'O1 FAIL: the revoked invitation should carry revoked_at, not responded_at';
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
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                               authorisation_method)
      VALUES (v_third, test.pid(v_player), 'carer', 'authorised', 'player_invite');
    RAISE EXCEPTION 'O3 FAIL: a second active helper row was inserted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_helpership;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                             authorisation_method)
    VALUES (v_third, test.pid(v_player), 'carer', 'authorised', 'player_invite')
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
             WHERE guardian_user_id = v_second AND dependent_player_id = test.pid(v_player)) THEN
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
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                             authorisation_method)
    VALUES (v_third, test.pid(v_attested), 'coach', 'authorised', 'guardian_attestation');
  BEGIN
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis,
                               authorisation_method)
      VALUES (v_second, test.pid(v_attested), 'carer', 'authorised', 'player_invite');
    RAISE EXCEPTION 'O6 FAIL: a helper joined an attested guardianship';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    PERFORM create_helper_invitation(v_attested, 'o-second@test.local', 'carer', repeat('6', 64));
    PERFORM accept_helper_invitation(repeat('6', 64), v_second, '2026-11-24');
    RAISE EXCEPTION 'O6 FAIL: an invited helper joined an attested guardianship';
  EXCEPTION WHEN unique_violation OR raise_exception THEN NULL;
  END;
  RAISE NOTICE 'O6 PASS: an attested guardianship takes the one active place';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
