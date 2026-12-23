-- =============================================================================
-- Regression test for versioned legal acceptance (#517 / payout Phase 2).
--
-- Acceptance of the Terms of Service and the Organizer Agreement is evidence
-- that a specific document version was agreed to, and the payout machinery
-- (Phases 5-6) refuses to move money when an organization hasn't accepted the
-- current version. A Terms acceptance is a terms_acceptances row (#1084): one
-- per version, per accepting account and per player it is accepted for. An
-- Organizer Agreement acceptance is an organizer_agreement_acceptances row
-- (#1094): one per organization and version.
--
-- Covers:
--   L1  a Terms version is an ISO date (chk_terms_acceptances_version_iso)
--   L2  on_behalf_basis is NULL exactly when an account accepts for its own
--       player, and set when a guardian accepts for a dependent
--   L3  a version is accepted once per account and player; a new version is
--       a new row, stamped with accepted_at
--   L4  an Organizer Agreement version is an ISO date, accepted once per
--       organization
--   L5  an acceptance stores its version, acceptor and accepted_at; a new
--       version is a new row
--   L6  the acceptance survives the acceptor being deleted (accepted_by SET
--       NULL) and goes with the organization
--   L7  handle_new_user records no Terms: the signup route inserts the
--       acceptance itself, so a terms_version in the metadata changes nothing
--   L8  a guardian's acceptance for a dependent survives the guardian's
--       account deletion with accepted_by NULL (the basis check is on insert
--       only)
--   L9  Organizer Agreement acceptances are read by admins holding
--       platform.org_application.read only; clients write none
--   L10 an acceptance of either document can't be edited or deleted, by the
--       server either (55000 APPEND_ONLY); the foreign key changes in L6 and
--       L8 still go through
--   L11 a purge that sets app.append_only_purge can delete them, and still
--       can't edit them; once it is unset, deletes are refused again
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
  v_sql      text;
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
  v_auth9    uuid := gen_random_uuid();
  v_admin    uuid;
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

  -- ---- L4: the Organizer Agreement's version rules -----------------------
  v_org := test.organization('LEGAL ORG');
  BEGIN
    INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
      VALUES (v_org, '9 Dec 2026', v_acceptor);
    RAISE EXCEPTION 'L4 FAIL: an Organizer Agreement version that isn''t an ISO date';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organizer_agreement_acceptances_version_iso%' THEN RAISE; END IF;
  END;
  INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
    VALUES (v_org, '2026-08-02', v_acceptor);
  BEGIN
    INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
      VALUES (v_org, '2026-08-02', v_acceptor);
    RAISE EXCEPTION 'L4 FAIL: the same version accepted twice';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_organizer_agreement_acceptances_version%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'L4 PASS — ISO versions, once per organization';

  -- ---- L5: a complete acceptance stores -----------------------------------
  SELECT version, accepted_at, accepted_by INTO v_version, v_at, v_by
    FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  IF v_version <> '2026-08-02' OR v_at IS NULL OR v_by <> v_acceptor THEN
    RAISE EXCEPTION 'L5 FAIL: stored acceptance = (%, %, %)', v_version, v_at, v_by;
  END IF;
  INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
    VALUES (v_org, current_organizer_agreement_version(), v_acceptor);
  SELECT count(*) INTO v_count FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'L5 FAIL: % acceptance rows after a second version', v_count;
  END IF;
  RAISE NOTICE 'L5 PASS — full acceptance stored, a row per version';

  -- ---- L6: deleting the acceptor must not erase the acceptance ------------
  DELETE FROM users WHERE id = v_acceptor;
  IF EXISTS (SELECT 1 FROM organizer_agreement_acceptances
              WHERE organization_id = v_org AND accepted_by IS NOT NULL)
     OR (SELECT count(*) FROM organizer_agreement_acceptances WHERE organization_id = v_org) <> 2 THEN
    RAISE EXCEPTION 'L6 FAIL: the acceptor''s deletion should only clear accepted_by';
  END IF;
  DELETE FROM organizations WHERE id = v_org;
  IF EXISTS (SELECT 1 FROM organizer_agreement_acceptances WHERE organization_id = v_org) THEN
    RAISE EXCEPTION 'L6 FAIL: acceptances outlived their organization';
  END IF;
  RAISE NOTICE 'L6 PASS — acceptance survives acceptor deletion, goes with the organization';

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

  -- ---- L9: who reads Organizer Agreement acceptances ----------------------
  v_user := test.account('legal-l9@test.local', 'L', 'Nine', v_auth9);
  v_admin := test.admin();
  v_org := test.organization('LEGAL ORG L9', true, v_user);
  INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
    VALUES (v_org, current_organizer_agreement_version(), v_user);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_auth9, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'L9 FAIL: an organizer reads % acceptance rows through the table', v_count;
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
      VALUES (v_org, '2027-01-01', v_user);
    RAISE EXCEPTION 'L9 FAIL: a client recorded an acceptance';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'L9 FAIL: the admin reads % of 1 acceptance', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'L9 PASS — admins read acceptances, clients write none';

  -- ---- L10: append-only ----------------------------------------------------
  FOR v_sql IN SELECT unnest(ARRAY[
    'UPDATE organizer_agreement_acceptances SET version = ''2027-01-01'' WHERE organization_id = %L',
    'UPDATE organizer_agreement_acceptances SET accepted_at = now() - interval ''1 year'' WHERE organization_id = %L',
    'UPDATE organizer_agreement_acceptances SET accepted_by = NULL WHERE organization_id = %L',
    'DELETE FROM organizer_agreement_acceptances WHERE organization_id = %L'
  ]) LOOP
    BEGIN
      EXECUTE format(v_sql, v_org);
      RAISE EXCEPTION 'L10 FAIL: allowed: %', v_sql;
    EXCEPTION WHEN SQLSTATE '55000' THEN
      IF SQLERRM NOT LIKE 'APPEND_ONLY: organizer_agreement_acceptances%' THEN RAISE; END IF;
    END;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM organizer_agreement_acceptances
                  WHERE organization_id = v_org AND accepted_by = v_user
                    AND version = current_organizer_agreement_version()) THEN
    RAISE EXCEPTION 'L10 FAIL: the acceptance changed';
  END IF;
  INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
    VALUES ('2026-12-01', v_user, test.pid(v_user));
  FOR v_sql IN SELECT unnest(ARRAY[
    'UPDATE terms_acceptances SET version = ''2027-01-01'' WHERE accepted_by = %L',
    'UPDATE terms_acceptances SET accepted_at = now() - interval ''1 year'' WHERE accepted_by = %L',
    'DELETE FROM terms_acceptances WHERE accepted_by = %L'
  ]) LOOP
    BEGIN
      EXECUTE format(v_sql, v_user);
      RAISE EXCEPTION 'L10 FAIL: allowed: %', v_sql;
    EXCEPTION WHEN SQLSTATE '55000' THEN
      IF SQLERRM NOT LIKE 'APPEND_ONLY: terms_acceptances%' THEN RAISE; END IF;
    END;
  END LOOP;
  IF (SELECT count(*) FROM terms_acceptances WHERE accepted_by = v_user AND version = '2026-12-01') <> 1 THEN
    RAISE EXCEPTION 'L10 FAIL: the Terms acceptance changed';
  END IF;
  RAISE NOTICE 'L10 PASS — an acceptance is never edited or deleted';

  -- ---- L11: a retention purge ----------------------------------------------
  PERFORM set_config('app.append_only_purge', 'on', true);
  FOR v_sql IN SELECT unnest(ARRAY[
    'UPDATE terms_acceptances SET version = ''2027-01-01''',
    'UPDATE organizer_agreement_acceptances SET version = ''2027-01-01'''
  ]) LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'L11 FAIL: a purge edited rows: %', v_sql;
    EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
    END;
  END LOOP;
  DELETE FROM terms_acceptances WHERE accepted_by = v_user;
  PERFORM set_config('app.append_only_purge', '', true);
  IF EXISTS (SELECT 1 FROM terms_acceptances WHERE accepted_by = v_user) THEN
    RAISE EXCEPTION 'L11 FAIL: the purge deleted nothing';
  END IF;
  BEGIN
    DELETE FROM organizer_agreement_acceptances WHERE organization_id = v_org;
    RAISE EXCEPTION 'L11 FAIL: a delete after the purge was allowed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  RAISE NOTICE 'L11 PASS — only a purge deletes, and it never edits';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
