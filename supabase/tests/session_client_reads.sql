-- =============================================================================
-- What the session client may read (#966, ADR 0039).
--
-- Covers:
--   S1  an invitee reads their own pending invitations, through any address of
--       their mailbox, and not an expired one, a revoked one, or someone
--       else's; the organization's staff read none; token_hash is refused; a
--       visitor is refused the table
--   S2  a participant and their guardian still read a tournament and its fees
--       once it is cancelled; a stranger and a visitor don't, and nobody
--       gains sight of a draft
--   S3  staff read their organization's agreement acceptances, only those with
--       org.update its application, and reschedule answers; another
--       organization's owner reads none of them
--   S4  organization_bank_account_status answers any member of that
--       organization and nobody else; the account itself needs
--       bank_account.read
--   S5  public_player_facts gives a visitor an age and a count, and nothing for
--       a deleted account; the date of birth stays unreadable
--   S6  tournament_starting_list is empty while registration is open, except to
--       a confirmed player or their active guardian (not for a pending or
--       cancelled registration, an ended guardianship or another tournament,
--       #1233), and full once it closes or the tournament is full;
--       a deleted account is left out, and a draft or cancelled one lists nobody
--   S7  a guardian reads what listDependents and loadHelpersOverview select
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs. A failing assertion
-- RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.act_as(p_user uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_user IS NULL THEN '{"role":"anon"}'
         ELSE json_build_object('sub', p_user, 'role', 'authenticated')::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', CASE WHEN p_user IS NULL THEN 'anon' ELSE 'authenticated' END);
END $$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got bigint, p_want bigint) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION '% FAIL: got %, expected %', p_label, p_got, p_want;
  END IF;
END $$;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_status tournament_status, p_max smallint DEFAULT 100)
RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds,
    max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, 'SCR ' || gen_random_uuid(), 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 5, 'swiss', 90, 0, p_max, p_status,
    CASE WHEN p_status <> 'draft' THEN 'scr-' || gen_random_uuid() END,
    CASE WHEN p_status <> 'draft' THEN now() END,
    CASE WHEN p_status <> 'draft' THEN now() + interval '20 days' END
  ) RETURNING id;
$$;

DO $$
DECLARE
  v_owner      uuid := test.account('scr-owner@test.local', 'Olive', 'Owner');
  v_admin      uuid := test.account('scr-admin@test.local', 'Abe', 'Admin');
  v_rival      uuid := test.account('scr-rival@test.local', 'Rita', 'Rival');
  v_invitee    uuid := test.account('scr.invitee@gmail.com', 'Ivy', 'Invitee');
  v_player     uuid := test.account('scr-player@test.local', 'Pat', 'Player', gen_random_uuid(), DATE '2000-02-29');
  v_leaver     uuid := test.account('scr-leaver@test.local', 'Lee', 'Leaver');
  v_guardian   uuid := test.account('scr-guardian@test.local', 'Gina', 'Guardian');
  v_child      uuid := test.dependent('Kai', 'Child');
  v_sibling    uuid := test.dependent('Sam', 'Child');
  v_org        uuid := test.organization('SCR ORG');
  v_rival_org  uuid := test.organization('SCR RIVAL ORG');
  v_role       smallint := (SELECT id FROM roles WHERE name = 'admin' AND scope = 'organization');
  v_open       uuid;
  v_cancelled  uuid;
  v_full       uuid;
  v_other      uuid;
  v_res        jsonb;
  v_draft      uuid;
  v_request    integer;
  v_reg        uuid;
  v_age        integer;
  v_joined     integer;
  v_who        uuid;
  v_n          bigint;
BEGIN
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_admin, 'admin', v_org);
  PERFORM test.grant(v_rival, 'owner', v_rival_org);
  INSERT INTO organization_pricing_plans (organization_id, plan)
    VALUES (v_org, 'standard'), (v_rival_org, 'standard');

  -- S1 ---------------------------------------------------------------------
  INSERT INTO organization_invitations (organization_id, email, role_id, token_hash, invited_by, sent_at, expires_at)
  VALUES
    (v_org,       'scrinvitee+chess@gmail.com', v_role, repeat('a', 64), v_owner, now(), now() + interval '30 days'),
    (v_rival_org, 'scr.invitee@gmail.com',      v_role, repeat('b', 64), v_rival, now() - interval '40 days', now() - interval '10 days'),
    (v_rival_org, 'someone@test.local',         v_role, repeat('c', 64), v_rival, now(), now() + interval '30 days');
  INSERT INTO organization_invitations (organization_id, email, role_id, token_hash, expires_at, status, revoked_at)
  VALUES (v_org, 'scr.invitee@gmail.com', v_role, repeat('d', 64), now() + interval '30 days', 'revoked', now());

  PERFORM pg_temp.act_as(v_invitee);
  SELECT count(id) INTO v_n FROM organization_invitations;
  PERFORM pg_temp.expect('S1 invitee', v_n, 1);
  BEGIN
    PERFORM token_hash FROM organization_invitations;
    RAISE EXCEPTION 'S1 FAIL: an invitee could read token_hash';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM pg_temp.act_as(v_owner);
  SELECT count(id) INTO v_n FROM organization_invitations;
  PERFORM pg_temp.expect('S1 owner', v_n, 0);
  RESET ROLE;
  PERFORM pg_temp.act_as(NULL);
  BEGIN
    PERFORM id FROM organization_invitations;
    RAISE EXCEPTION 'S1 FAIL: a visitor could read organization_invitations';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'S1 PASS';

  -- S2 ---------------------------------------------------------------------
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_guardian, v_child, 'parent', 'minor');
  v_cancelled := pg_temp.tournament(v_org, 'published');
  v_draft := pg_temp.tournament(v_org, 'draft');
  v_reg := test.paid_registration(v_cancelled, 10000, v_player);
  PERFORM test.create_registration_with_payment(v_child, v_cancelled, 'standard', 10000, v_guardian);
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_cancelled;

  FOREACH v_who IN ARRAY ARRAY[v_player, v_guardian] LOOP
    PERFORM pg_temp.act_as(v_who);
    SELECT count(*) INTO v_n FROM tournaments WHERE id IN (v_cancelled, v_draft);
    PERFORM pg_temp.expect('S2 participant tournament', v_n, 1);
    SELECT count(*) INTO v_n FROM tournament_entry_fees WHERE tournament_id = v_cancelled;
    PERFORM pg_temp.expect('S2 participant fee', v_n, 1);
    RESET ROLE;
  END LOOP;
  FOREACH v_who IN ARRAY ARRAY[v_rival, NULL] LOOP
    PERFORM pg_temp.act_as(v_who);
    SELECT count(*) INTO v_n FROM tournaments WHERE id IN (v_cancelled, v_draft);
    PERFORM pg_temp.expect('S2 outsider tournament', v_n, 0);
    SELECT count(*) INTO v_n FROM tournament_entry_fees WHERE tournament_id = v_cancelled;
    PERFORM pg_temp.expect('S2 outsider fee', v_n, 0);
    RESET ROLE;
  END LOOP;
  RAISE NOTICE 'S2 PASS';

  -- S3 ---------------------------------------------------------------------
  INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
    VALUES (v_org, '2026-01-01', v_owner);
  INSERT INTO organization_applications (organization_id, entity_type, registration_number, registered_name, submitted_by)
    VALUES (v_org, 'company', '202601012345', 'SCR ORG SDN BHD', NULL);
  INSERT INTO tournament_reschedule_requests
      (tournament_id, requested_by, reason, old_start_date, old_end_date, new_start_date, new_end_date,
       status, reviewed_at, choice_deadline)
    VALUES (v_cancelled, v_owner, 'Venue', current_date + 30, current_date + 31, current_date + 40, current_date + 41,
            'approved', now(), now() + interval '3 days')
    RETURNING id INTO v_request;
  INSERT INTO tournament_reschedule_responses (request_id, registration_id) VALUES (v_request, v_reg);

  PERFORM pg_temp.act_as(v_owner);
  SELECT count(*) INTO v_n FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  PERFORM pg_temp.expect('S3 owner agreement', v_n, 1);
  SELECT count(*) INTO v_n FROM organization_applications WHERE organization_id = v_org;
  PERFORM pg_temp.expect('S3 owner application', v_n, 1);
  SELECT count(*) INTO v_n FROM tournament_reschedule_responses WHERE request_id = v_request;
  PERFORM pg_temp.expect('S3 owner choices', v_n, 1);
  RESET ROLE;
  PERFORM pg_temp.act_as(v_admin);
  SELECT count(*) INTO v_n FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  PERFORM pg_temp.expect('S3 admin agreement', v_n, 1);
  SELECT count(*) INTO v_n FROM organization_applications WHERE organization_id = v_org;
  PERFORM pg_temp.expect('S3 admin application', v_n, 0);
  SELECT count(*) INTO v_n FROM tournament_reschedule_responses WHERE request_id = v_request;
  PERFORM pg_temp.expect('S3 admin choices', v_n, 1);
  RESET ROLE;
  PERFORM pg_temp.act_as(v_rival);
  SELECT (SELECT count(*) FROM organizer_agreement_acceptances WHERE organization_id = v_org)
       + (SELECT count(*) FROM organization_applications WHERE organization_id = v_org)
       + (SELECT count(*) FROM tournament_reschedule_responses WHERE request_id = v_request) INTO v_n;
  PERFORM pg_temp.expect('S3 rival', v_n, 0);
  RESET ROLE;
  RAISE NOTICE 'S3 PASS';

  -- S4 ---------------------------------------------------------------------
  PERFORM set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'SCR ORG', '512345678901', v_owner);
  PERFORM pg_temp.act_as(v_admin);
  SELECT count(*) INTO v_n FROM organization_bank_account_status(v_org) WHERE status = 'pending';
  PERFORM pg_temp.expect('S4 admin status', v_n, 1);
  SELECT count(*) INTO v_n FROM organization_bank_accounts;
  PERFORM pg_temp.expect('S4 admin account', v_n, 0);
  RESET ROLE;
  PERFORM pg_temp.act_as(v_rival);
  SELECT count(*) INTO v_n FROM organization_bank_account_status(v_org);
  PERFORM pg_temp.expect('S4 rival status', v_n, 0);
  RESET ROLE;
  RAISE NOTICE 'S4 PASS';

  -- S5, S6 -----------------------------------------------------------------
  v_open := pg_temp.tournament(v_org, 'published');
  PERFORM test.paid_registration(v_open, 10000, v_player);
  PERFORM test.paid_registration(v_open, 10000, v_leaver);
  v_full := pg_temp.tournament(v_org, 'published', 2::smallint);
  PERFORM test.paid_registration(v_full, 10000, v_player);
  PERFORM test.paid_registration(v_full, 10000, v_guardian);

  PERFORM pg_temp.act_as(NULL);
  SELECT age, tournaments_joined INTO v_age, v_joined FROM public_player_facts(test.player_of(v_player));
  PERFORM pg_temp.expect('S5 age', v_age, extract(year FROM age((now() AT TIME ZONE 'UTC')::date, DATE '2000-02-29'))::bigint);
  PERFORM pg_temp.expect('S5 joined', v_joined, 2);
  SELECT count(*) INTO v_n FROM player_details;
  PERFORM pg_temp.expect('S5 details', v_n, 0);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_open);
  PERFORM pg_temp.expect('S6 visitor, open', v_n, 0);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_full);
  PERFORM pg_temp.expect('S6 visitor, full', v_n, 2);
  RESET ROLE;
  PERFORM pg_temp.act_as(v_rival);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_open);
  PERFORM pg_temp.expect('S6 stranger, open', v_n, 0);
  RESET ROLE;
  PERFORM pg_temp.act_as(v_player);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_open);
  PERFORM pg_temp.expect('S6 player, open', v_n, 2);
  RESET ROLE;

  v_other := pg_temp.tournament(v_org, 'published');
  PERFORM test.paid_registration(v_other, 10000, v_leaver);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_guardian, v_sibling, 'parent', 'minor');
  v_res := test.create_registration_with_payment(v_sibling, v_other, 'standard', 10000, v_guardian);
  PERFORM pg_temp.act_as(v_guardian);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_other);
  PERFORM pg_temp.expect('S6 guardian, dependent pending', v_n, 0);
  RESET ROLE;
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, 10000);
  PERFORM pg_temp.act_as(v_guardian);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_open);
  PERFORM pg_temp.expect('S6 guardian, dependent in another tournament', v_n, 0);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_other);
  PERFORM pg_temp.expect('S6 guardian, dependent confirmed', v_n, 2);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_other) l WHERE l.id = v_sibling;
  PERFORM pg_temp.expect('S6 guardian, dependent in the list', v_n, 1);
  RESET ROLE;
  UPDATE registrations SET status = 'cancelled', cancelled_at = now(),
      cancellation_reason = 'payment_expired', confirmed_at = NULL
   WHERE id = (v_res->>'registration_id')::uuid;
  PERFORM pg_temp.act_as(v_guardian);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_other);
  PERFORM pg_temp.expect('S6 guardian, dependent cancelled', v_n, 0);
  RESET ROLE;
  UPDATE registrations SET status = 'confirmed', confirmed_at = now(),
      cancellation_reason = NULL, cancelled_at = NULL
   WHERE id = (v_res->>'registration_id')::uuid;
  PERFORM pg_temp.act_as(v_rival);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_other);
  PERFORM pg_temp.expect('S6 stranger, dependent''s tournament', v_n, 0);
  RESET ROLE;
  UPDATE guardianships SET status = 'revoked', revoked_at = now()
   WHERE guardian_user_id = v_guardian AND dependent_player_id = v_sibling;
  PERFORM pg_temp.act_as(v_guardian);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_other);
  PERFORM pg_temp.expect('S6 former guardian', v_n, 0);
  RESET ROLE;

  UPDATE tournaments SET registration_closed_at = now() WHERE id = v_open;
  -- An account with an entry to come can't start its deletion (#1050), so set
  -- the state the reads are tested against directly.
  PERFORM set_config('session_replication_role', 'replica', true);
  UPDATE users SET deleted_at = now() WHERE id = v_leaver;
  PERFORM set_config('session_replication_role', 'origin', true);
  PERFORM pg_temp.act_as(NULL);
  SELECT count(*) INTO v_n FROM tournament_starting_list(v_open);
  PERFORM pg_temp.expect('S6 visitor, closed', v_n, 1);
  SELECT count(*) INTO v_n FROM public_player_facts(test.player_of(v_leaver));
  PERFORM pg_temp.expect('S5 deleted', v_n, 0);
  SELECT (SELECT count(*) FROM tournament_starting_list(v_cancelled))
       + (SELECT count(*) FROM tournament_starting_list(v_draft)) INTO v_n;
  PERFORM pg_temp.expect('S6 cancelled and draft', v_n, 0);
  RESET ROLE;
  RAISE NOTICE 'S5, S6 PASS';

  -- S7 ---------------------------------------------------------------------
  PERFORM pg_temp.act_as(v_guardian);
  SELECT count(*) INTO v_n
    FROM guardianships g
    JOIN players p ON p.id = g.dependent_player_id
    JOIN player_details d ON d.player_id = p.id
   WHERE g.guardian_user_id = v_guardian AND g.status = 'active'
     AND p.first_name = 'Kai' AND d.date_of_birth IS NOT NULL;
  PERFORM pg_temp.expect('S7 guardian', v_n, 1);
  RESET ROLE;
  RAISE NOTICE 'S7 PASS';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
