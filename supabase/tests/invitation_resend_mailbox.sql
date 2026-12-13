-- =============================================================================
-- Regression test: a resent invitation keeps created_at, and organization
-- invitations match addresses by mailbox (#961).
--
-- Covers:
--   R1  resending an organization invitation advances last_sent_at and
--       expires_at and leaves created_at alone
--   R2  an invitation to the dotted Gmail form is listed for, and accepted by,
--       the account that signed up without the dots
--   R3  clients can't call the lookup
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_owner   uuid;
  v_invitee uuid;
  v_org     uuid;
  v_id      uuid;
  v_before  organization_invitations;
  v_after   organization_invitations;
BEGIN
  INSERT INTO users (email, first_name, last_name) VALUES ('mb-owner@test.local', 'O', 'T') RETURNING id INTO v_owner;
  INSERT INTO users (email, first_name, last_name) VALUES ('janedoe@gmail.com', 'J', 'D') RETURNING id INTO v_invitee;
  INSERT INTO organizations (name, approval_status, entity_type, reviewed_at) VALUES ('MAILBOX ORG', 'approved', 'individual', now()) RETURNING id INTO v_org;
  INSERT INTO organization_memberships (organization_id, user_id, role_id)
    VALUES (v_org, v_owner, (SELECT id FROM roles WHERE name = 'owner'));

  -- ===== R1 ===============================================================
  v_id := (create_organization_invitation(v_org, 'Jane.Doe@gmail.com', 'member', v_owner,
            encode(sha256('mb-a'::bytea), 'hex')) ->> 'id')::uuid;
  UPDATE organization_invitations
     SET created_at = now() - interval '2 days', last_sent_at = now() - interval '2 days',
         expires_at = now() + interval '28 days'
   WHERE id = v_id;
  SELECT * INTO v_before FROM organization_invitations WHERE id = v_id;
  PERFORM create_organization_invitation(v_org, 'jane.doe@gmail.com', 'admin', v_owner,
            encode(sha256('mb-b'::bytea), 'hex'));
  SELECT * INTO v_after FROM organization_invitations WHERE id = v_id;
  IF v_after.created_at <> v_before.created_at
     OR v_after.last_sent_at <= v_before.last_sent_at
     OR v_after.expires_at <= v_before.expires_at THEN
    RAISE EXCEPTION 'R1 FAIL: created % -> %, last sent % -> %', v_before.created_at,
      v_after.created_at, v_before.last_sent_at, v_after.last_sent_at;
  END IF;
  RAISE NOTICE 'R1 PASS — a resend keeps created_at and moves last_sent_at';

  -- ===== R2 ===============================================================
  IF NOT EXISTS (SELECT 1 FROM pending_organization_invitations_for_user(v_invitee) WHERE id = v_id) THEN
    RAISE EXCEPTION 'R2 FAIL: the dotted-address invitation isn''t listed for the undotted account';
  END IF;
  PERFORM accept_organization_invitation_by_id(v_id, v_invitee);
  IF NOT EXISTS (SELECT 1 FROM organization_memberships WHERE organization_id = v_org AND user_id = v_invitee) THEN
    RAISE EXCEPTION 'R2 FAIL: accepting didn''t add the membership';
  END IF;
  RAISE NOTICE 'R2 PASS — addresses reaching one mailbox match';

  -- ===== R3 ===============================================================
  IF has_function_privilege('authenticated', 'pending_organization_invitations_for_user(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'pending_organization_invitations_for_user(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'R3 FAIL: clients can call the lookup';
  END IF;
  RAISE NOTICE 'R3 PASS — the lookup is server-only';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
