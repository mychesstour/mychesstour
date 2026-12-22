-- =============================================================================
-- Regression test for versioned legal acceptance (#517 / payout Phase 2).
--
-- Acceptance of the Terms of Service and the Organizer Agreement is evidence
-- that a specific document version was agreed to, and the payout machinery
-- (Phases 5-6) refuses to move money when an organization's agreement_version
-- is not current. A Terms acceptance is a terms_acceptances row (#1084): one
-- per version, per accepting account and per player it is accepted for.
--
-- Covers:
--   L1  a Terms version is an ISO date (chk_terms_acceptances_version_iso)
--   L2  on_behalf_basis is NULL exactly when an account accepts for its own
--       player, and set when a guardian accepts for a dependent
--   L3  a version is accepted once per account and player; a new version is
--       a new row, stamped with accepted_at
--   L4  organizations.chk_agreement_shape rejects half-written acceptances
--   L5  a full organization acceptance (version + timestamp + acceptor) stores
--   L6  agreement_accepted_by survives the acceptor being deleted (SET NULL) —
--       the acceptance itself must not vanish with the user record
--   L7  handle_new_user records no Terms: the signup route inserts the
--       acceptance itself, so a terms_version in the metadata changes nothing
--   L8  a guardian's acceptance for a dependent survives the guardian's
--       account deletion with accepted_by NULL (the basis check is on insert
--       only)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- L7 inserts into auth.users directly to fire on_auth_user_created; that is
-- what the signup route does through the Auth API.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user     uuid;
  v_acceptor uuid;
  v_org      uuid;
  v_auth     uuid := gen_random_uuid();
  v_version  text;
  v_at       timestamptz;
  v_by       uuid;
  v_player   uuid;
  v_kid      uuid;
  v_count    integer;
BEGIN
  -- ---- L1: a version is an ISO date --------------------------------------
  v_user := test.account('legal-l1@test.local', 'L', 'One');
  v_player := test.pid(v_user);
  BEGIN
    INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
    VALUES ('v2', v_user, v_player);
    RAISE EXCEPTION 'L1 FAIL: a Terms version that is not a date was stored';
  EXCEPTION
    WHEN check_violation THEN
      RAISE NOTICE 'L1 PASS — a Terms version must be an ISO date';
  END;

  -- ---- L2: the basis says whose Terms they are ----------------------------
  v_kid := test.dependent('Lia', 'Kid');
  BEGIN
    INSERT INTO terms_acceptances (version, accepted_by, on_behalf, on_behalf_basis)
    VALUES ('2026-08-02', v_user, v_player, 'minor');
    RAISE EXCEPTION 'L2 FAIL: an own acceptance was stored with a basis';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
    VALUES ('2026-08-02', v_user, v_kid);
    RAISE EXCEPTION 'L2 FAIL: an acceptance for a dependent was stored with no basis';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO terms_acceptances (version, accepted_by, on_behalf, on_behalf_basis)
  VALUES ('2026-08-02', v_user, v_kid, 'minor');
  RAISE NOTICE 'L2 PASS — the basis is NULL for an own acceptance and set for a dependent';

  -- ---- L3: once per version, a row per version -----------------------------
  INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
  VALUES ('2026-08-02', v_user, v_player);
  BEGIN
    INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
    VALUES ('2026-08-02', v_user, v_player);
    RAISE EXCEPTION 'L3 FAIL: the same version was accepted twice';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
  VALUES ('2026-11-24', v_user, v_player);
  SELECT version, accepted_at INTO v_version, v_at
  FROM terms_acceptances WHERE on_behalf = v_player ORDER BY version DESC LIMIT 1;
  IF v_version <> '2026-11-24' OR v_at IS NULL THEN
    RAISE EXCEPTION 'L3 FAIL: the newest acceptance is (%, %)', v_version, v_at;
  END IF;
  v_acceptor := test.account('legal-l3b@test.local', 'L', 'ThreeB');
  RAISE NOTICE 'L3 PASS — a version once per account and player, a row per version';

  -- ---- L4: the same rule on organizations ---------------------------------
  BEGIN
    INSERT INTO organizations (name, agreement_version, entity_type)
      VALUES ('LEGAL ORG L4', '2026-08-02', 'individual');
    RAISE EXCEPTION 'L4 FAIL: organizations accepted an agreement_version with no timestamp';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  BEGIN
    INSERT INTO organizations (name, agreement_accepted_at, entity_type)
      VALUES ('LEGAL ORG L4b', now(), 'individual');
    RAISE EXCEPTION 'L4 FAIL: organizations accepted an agreement_accepted_at with no version';
  EXCEPTION
    WHEN check_violation THEN
      RAISE NOTICE 'L4 PASS — half-written organization acceptances rejected';
  END;

  -- ---- L5: a complete acceptance stores -----------------------------------
  INSERT INTO organizations (name, agreement_version, agreement_accepted_at,
                             agreement_accepted_by, entity_type)
    VALUES ('LEGAL ORG', '2026-08-02', now(), v_acceptor, 'individual')
    RETURNING id INTO v_org;

  SELECT agreement_version, agreement_accepted_at, agreement_accepted_by
    INTO v_version, v_at, v_by
  FROM organizations WHERE id = v_org;

  IF v_version <> '2026-08-02' OR v_at IS NULL OR v_by <> v_acceptor THEN
    RAISE EXCEPTION 'L5 FAIL: stored acceptance = (%, %, %)', v_version, v_at, v_by;
  END IF;
  RAISE NOTICE 'L5 PASS — full acceptance stored';

  -- ---- L6: deleting the acceptor must not erase the acceptance ------------
  DELETE FROM users WHERE id = v_acceptor;

  SELECT agreement_version, agreement_accepted_at, agreement_accepted_by
    INTO v_version, v_at, v_by
  FROM organizations WHERE id = v_org;

  IF v_version IS NULL OR v_at IS NULL THEN
    RAISE EXCEPTION 'L6 FAIL: acceptance lost when the acceptor was deleted';
  END IF;
  IF v_by IS NOT NULL THEN
    RAISE EXCEPTION 'L6 FAIL: agreement_accepted_by=% (expected NULL after ON DELETE SET NULL)', v_by;
  END IF;
  RAISE NOTICE 'L6 PASS — acceptance survives acceptor deletion, FK nulled';

  -- ---- L7: signup records no Terms itself ------------------------------
  INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (v_auth, 'legal-l7@test.local',
            '{"first_name":"L","last_name":"Seven","date_of_birth":"1990-01-01","terms_version":"2026-08-02"}'::jsonb);
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = v_auth) THEN
    RAISE EXCEPTION 'L7 FAIL: handle_new_user did not create a users row';
  END IF;
  IF EXISTS (SELECT 1 FROM terms_acceptances WHERE accepted_by = v_auth) THEN
    RAISE EXCEPTION 'L7 FAIL: handle_new_user recorded a Terms acceptance';
  END IF;
  RAISE NOTICE 'L7 PASS — the signup route, not the trigger, records the Terms';

  -- ---- L8: a dependent's acceptance outlives the guardian's account -------
  DELETE FROM auth.users WHERE id = v_user;
  SELECT count(*) INTO v_count FROM terms_acceptances
  WHERE on_behalf = v_kid AND accepted_by IS NULL AND on_behalf_basis = 'minor';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'L8 FAIL: the dependent''s acceptance did not survive (% rows)', v_count;
  END IF;
  IF EXISTS (SELECT 1 FROM terms_acceptances WHERE on_behalf = v_player) THEN
    RAISE EXCEPTION 'L8 FAIL: the deleted account''s own acceptances stayed';
  END IF;
  RAISE NOTICE 'L8 PASS — a guardian''s acceptance for a dependent survives, accepted_by NULL';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
