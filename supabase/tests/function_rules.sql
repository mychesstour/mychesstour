-- =============================================================================
-- Function rules (#1002): error codes, audit scope, actor checks, review
-- actions, and the shared date helpers.
--
-- Covers:
--   F1  a unique violation inside an audited write reaches the caller as 23505,
--       not as a P0001 re-raised by the trigger
--   F2  audit rows of the tournament-scoped tables carry the organization
--   F3  token_hash is masked in helper_invitations and account_claims snapshots
--   F4  every admin function refuses an actor without platform.manage (42501),
--       and the payout sweep (no actor) still queues
--   F5  an organization function refuses a member without the permission
--   F6  every review function refuses a NULL or unknown action (22023), and a
--       reject with no reason
--   F7  review_organization_application reviews only a pending application;
--       approving an approved one changes nothing
--   F8  a 29 February birth turns 18 on 1 March, in the helper and in the
--       age-out job
--   F9  assert_email_shaped refuses a NULL or malformed address (22023)
--
-- HOW TO RUN: run.sh, after the migrations and _helpers.sql. Runs in a
-- transaction that rolls back. Prints "ALL SCENARIOS PASSED".
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.expect(p_label text, p_err text, p_prefix text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE p_prefix || '%' THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_prefix, COALESCE(p_err, 'no error');
  END IF;
END $$;

DO $$
DECLARE
  v_admin     uuid;
  v_user      uuid;
  v_member    uuid;
  v_owner     uuid;
  v_guardian  uuid;
  v_child     uuid;
  v_org       uuid;
  v_approved  uuid;
  v_t         uuid;
  v_req       uuid;
  v_result    jsonb;
  v_snapshot  jsonb;
  v_row       record;
  v_name      text;
BEGIN
  v_admin  := test.admin();
  v_user   := test.account('fr-user@test.local', 'Fay', 'User');
  v_member := test.account('fr-member@test.local', 'Mo', 'Member');
  v_owner  := test.account('fr-owner@test.local', 'Ola', 'Owner');

  INSERT INTO organizations (name, entity_type, approval_status, reviewed_at)
    VALUES ('FR ORG', 'individual', 'approved', now())
    RETURNING id INTO v_org;
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_member, 'member', v_org);

  INSERT INTO tournaments (organization_id, name, entry_fees)
    VALUES (v_org, 'FR DRAFT', '{"standard": {"amount_cents": 0}}')
    RETURNING id INTO v_t;

  -- ===== F1 ===============================================================
  PERFORM pg_temp.expect('F1',
    pg_temp.error_of(format(
      'INSERT INTO organization_memberships (organization_id, user_id, role_id)
       SELECT %L, %L, id FROM roles WHERE name = ''member'' AND scope = ''organization''',
      v_org, v_member)),
    '23505');
  RAISE NOTICE 'F1 PASS — a unique violation in an audited write arrives as 23505';

  -- ===== F2 ===============================================================
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_owner, 'Venue lost')
    RETURNING id INTO v_req;
  INSERT INTO tournament_schedule_items (tournament_id, title, starts_at, ends_at, sort_order)
    VALUES (v_t, 'Round 1', now() + interval '30 days', now() + interval '30 days 3 hours', 0);
  INSERT INTO organization_registered_names (organization_id, registered_name)
    VALUES (v_org, 'FR ORGANISATION');
  FOREACH v_name IN ARRAY ARRAY['tournament_cancellation_requests', 'tournament_schedule_items',
                                'organization_registered_names'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM audit_logs
       WHERE table_name = v_name AND action = 'INSERT' AND organization_id = v_org
    ) THEN
      RAISE EXCEPTION 'F2 FAIL: the % audit row has no organization', v_name;
    END IF;
  END LOOP;
  RAISE NOTICE 'F2 PASS — tournament-scoped audit rows carry the organization';

  -- ===== F3 ===============================================================
  FOREACH v_name IN ARRAY ARRAY['helper_invitations', 'account_claims'] LOOP
    v_snapshot := redact_audit_snapshot(v_name, jsonb_build_object('token_hash', repeat('a', 64)));
    IF v_snapshot->>'token_hash' = repeat('a', 64) THEN
      RAISE EXCEPTION 'F3 FAIL: % token_hash kept in the audit snapshot', v_name;
    END IF;
  END LOOP;
  RAISE NOTICE 'F3 PASS — handover and helper link hashes are masked in audit snapshots';

  -- ===== F4 ===============================================================
  PERFORM pg_temp.expect('F4 org application',
    pg_temp.error_of(format('SELECT review_organization_application(%L, %L, ''approve'', NULL)', v_org, v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 cancellation',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%L, %L, ''approve'', NULL)', v_req, v_owner)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 reschedule',
    pg_temp.error_of(format('SELECT review_tournament_reschedule(%L, %L, ''approve'', NULL)', gen_random_uuid(), v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 bank name',
    pg_temp.error_of(format('SELECT review_bank_account_name(%L, %L, ''confirm'', ''ok'')', gen_random_uuid(), v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 payout request',
    pg_temp.error_of(format('SELECT review_payout_request(%L, %L, ''approve'', NULL)', gen_random_uuid(), v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 prize award',
    pg_temp.error_of(format('SELECT review_prize_award(%L, %L, ''approve'', NULL)', gen_random_uuid(), v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 chargeback',
    pg_temp.error_of(format('SELECT close_chargeback(%L, %L)', gen_random_uuid(), v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 prize return',
    pg_temp.error_of(format('SELECT record_manual_prize_return(%L, %L, ''TRF'', interval ''0 seconds'')', gen_random_uuid(), v_user)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 queue payout',
    pg_temp.error_of(format('SELECT queue_payout(%L, ''automatic'', NULL, %L)', v_t, v_owner)),
    '42501 FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 commission',
    pg_temp.error_of(format('SELECT schedule_commission_change(0.05, now() + interval ''60 days'', %L)', v_user)),
    '42501 COMMISSION_FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 adjustment',
    pg_temp.error_of(format('SELECT record_payout_adjustment(%L, 100, ''TRF'', %L)', v_t, v_user)),
    '42501 ADJUSTMENT_FORBIDDEN: platform.manage');
  PERFORM pg_temp.expect('F4 no actor',
    pg_temp.error_of(format('SELECT review_organization_application(%L, NULL, ''approve'', NULL)', v_org)),
    '42501 FORBIDDEN: platform.manage');
  -- The sweep's call (no actor) gets past the actor check to the tournament's
  -- own refusal: a draft has nothing to pay out.
  IF pg_temp.error_of(format('SELECT queue_payout(%L, ''automatic'', NULL, NULL)', v_t)) LIKE '42501%' THEN
    RAISE EXCEPTION 'F4 FAIL: the sweep''s queue_payout (no actor) was refused as forbidden';
  END IF;
  RAISE NOTICE 'F4 PASS — admin functions check platform.manage themselves';

  -- ===== F5 ===============================================================
  PERFORM pg_temp.expect('F5 bank account',
    pg_temp.error_of(format(
      'SELECT set_organization_bank_account(%L, ''MBBEMYKL'', ''Maybank'', ''FR'', ''1234567890'', %L)', v_org, v_member)),
    '42501 FORBIDDEN: bank_account.manage');
  PERFORM pg_temp.expect('F5 winner',
    pg_temp.error_of(format(
      'SELECT record_tournament_winner(%L, ''Open'', ''1st'', test.pid(%L), %L)', v_t, v_user, v_member)),
    '42501 FORBIDDEN: tournament.edit');
  PERFORM pg_temp.expect('F5 remove winner',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L, %L)', v_t, gen_random_uuid(), v_member)),
    '42501 FORBIDDEN: tournament.edit');
  PERFORM pg_temp.expect('F5 prize award',
    pg_temp.error_of(format(
      'SELECT enter_prize_award(%L, test.pid(%L), ''Open'', ''1st'', 1000, %L)', v_t, v_user, v_member)),
    '42501 FORBIDDEN: payout.request');
  PERFORM pg_temp.expect('F5 withdraw award',
    pg_temp.error_of(format('SELECT withdraw_prize_award(%L, %L, %L)', v_t, gen_random_uuid(), v_member)),
    '42501 FORBIDDEN: payout.request');
  PERFORM pg_temp.expect('F5 early payout',
    pg_temp.error_of(format('SELECT request_early_payout(%L, %L, 1000, ''Venue'')', v_t, v_member)),
    '42501 PAYOUT_FORBIDDEN: payout.request');
  PERFORM pg_temp.expect('F5 invitation',
    pg_temp.error_of(format(
      'SELECT create_organization_invitation(%L, ''fr-new@test.local'', ''member'', %L, %L)', v_org, v_member, repeat('f', 64))),
    '42501 INVITATION_FORBIDDEN: org.invite');
  RAISE NOTICE 'F5 PASS — organization functions check the member''s permission themselves';

  -- ===== F6 ===============================================================
  PERFORM pg_temp.expect('F6 org application NULL',
    pg_temp.error_of(format('SELECT review_organization_application(%L, %L, NULL, NULL)', v_org, v_admin)), '22023');
  PERFORM pg_temp.expect('F6 org application unknown',
    pg_temp.error_of(format('SELECT review_organization_application(%L, %L, ''approved'', NULL)', v_org, v_admin)), '22023');
  PERFORM pg_temp.expect('F6 org application reasonless',
    pg_temp.error_of(format('SELECT review_organization_application(%L, %L, ''reject'', ''  '')', v_org, v_admin)), '22023');
  PERFORM pg_temp.expect('F6 cancellation NULL',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%L, %L, NULL, NULL)', v_req, v_admin)), '22023');
  PERFORM pg_temp.expect('F6 cancellation reasonless',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%L, %L, ''reject'', NULL)', v_req, v_admin)), '22023');
  PERFORM pg_temp.expect('F6 reschedule NULL',
    pg_temp.error_of(format('SELECT review_tournament_reschedule(%L, %L, NULL, NULL)', gen_random_uuid(), v_admin)), '22023');
  PERFORM pg_temp.expect('F6 bank name NULL',
    pg_temp.error_of(format('SELECT review_bank_account_name(%L, %L, NULL, ''ok'')', gen_random_uuid(), v_admin)), '22023');
  PERFORM pg_temp.expect('F6 payout request NULL',
    pg_temp.error_of(format('SELECT review_payout_request(%L, %L, NULL, NULL)', gen_random_uuid(), v_admin)), '22023');
  PERFORM pg_temp.expect('F6 prize award NULL',
    pg_temp.error_of(format('SELECT review_prize_award(%L, %L, NULL, NULL)', gen_random_uuid(), v_admin)), '22023');
  IF (SELECT status FROM tournament_cancellation_requests WHERE id = v_req) <> 'pending' THEN
    RAISE EXCEPTION 'F6 FAIL: a refused review changed the cancellation request';
  END IF;
  RAISE NOTICE 'F6 PASS — review functions refuse a NULL or unknown action and a reasonless reject';

  -- ===== F7 ===============================================================
  v_approved := v_org;
  v_result := review_organization_application(v_approved, v_admin, 'approve', NULL);
  IF NOT (v_result->>'already_reviewed')::boolean THEN
    RAISE EXCEPTION 'F7 FAIL: approving an approved application did not report already_reviewed';
  END IF;
  IF EXISTS (SELECT 1 FROM organization_application_events WHERE organization_id = v_approved) THEN
    RAISE EXCEPTION 'F7 FAIL: approving an approved application wrote an event';
  END IF;
  PERFORM pg_temp.expect('F7 reject approved',
    pg_temp.error_of(format('SELECT review_organization_application(%L, %L, ''reject'', ''Changed our mind'')', v_approved, v_admin)),
    'P0001 APPLICATION_NOT_PENDING');
  IF (SELECT approval_status FROM organizations WHERE id = v_approved) <> 'approved' THEN
    RAISE EXCEPTION 'F7 FAIL: the refused review changed the organization';
  END IF;
  RAISE NOTICE 'F7 PASS — only a pending application is reviewed';

  -- ===== F8 ===============================================================
  IF eighteenth_birthday('2008-02-29') <> '2026-03-01'
     OR eighteenth_birthday('2006-03-01') <> '2024-03-01'
     OR eighteenth_birthday('2007-02-28') <> '2025-02-28'
     OR eighteenth_birthday('2008-12-31') <> '2026-12-31' THEN
    RAISE EXCEPTION 'F8 FAIL: eighteenth_birthday is off';
  END IF;

  v_guardian := test.account('fr-guardian@test.local', 'Gus', 'Guardian');
  v_child := test.dependent('Lea', 'Leap', '2000-02-29');
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship,
                             basis, terms_version, terms_accepted_at)
    VALUES (v_guardian, v_child, 'parent', 'minor', '2026-11-24', now());
  SELECT * INTO v_row FROM end_aged_out_minor_guardianships(0) WHERE dependent_player_id = v_child;
  IF v_row.turns_18_on IS DISTINCT FROM '2018-03-01'::date THEN
    RAISE EXCEPTION 'F8 FAIL: the age-out job gave a 29 February birth an eighteenth birthday of %', v_row.turns_18_on;
  END IF;
  RAISE NOTICE 'F8 PASS — a 29 February birth turns 18 on 1 March';

  -- ===== F9 ===============================================================
  PERFORM pg_temp.expect('F9 NULL', pg_temp.error_of('SELECT assert_email_shaped(NULL)'), '22023 INVALID_EMAIL');
  PERFORM pg_temp.expect('F9 no domain', pg_temp.error_of('SELECT assert_email_shaped(''a@b'')'), '22023 INVALID_EMAIL');
  PERFORM pg_temp.expect('F9 space', pg_temp.error_of('SELECT assert_email_shaped(''a b@c.test'')'), '22023 INVALID_EMAIL');
  PERFORM assert_email_shaped('a.b+c@d.test');
  RAISE NOTICE 'F9 PASS — one email shape check';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
