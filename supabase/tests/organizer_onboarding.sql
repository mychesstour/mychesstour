-- =============================================================================
-- Regression test for organizer onboarding (#518 / payout Phase 3).
--
-- This phase produces the verified recipient every later payout phase depends
-- on, so two invariants are load-bearing:
--
--   1. An organization has AT MOST ONE active bank account, and changing any
--      detail supersedes the old row rather than editing it. Editing in place
--      would leave a 'verified' stamp attached to details nobody verified —
--      money would then move to an unchecked account.
--   2. Creating an application is ALL OR NOTHING. A partial failure that left
--      the organization row behind would take its name with it, and the
--      applicant could never retry.
--
-- Covers:
--   B1  set_organization_bank_account raises P0002 for an unknown organization
--   B2  a first save inserts one active 'pending' row
--   B3  an unchanged re-save of a VERIFIED row is a no-op (same id, verification
--       intact)
--   B4  an unchanged re-save of a PENDING row is a no-op (its id is the
--       in-flight CHIP reference)
--   B5  an unchanged re-save of a REJECTED row DOES supersede — that is a retry
--   B6  a changed save supersedes: exactly one active row, back to 'pending',
--       old row retained with is_active = false
--   B7  one account cannot be the active destination for two organizations
--   B8  the same account IS reusable once the other org's row is superseded
--   C1  create_organization_application creates the org and its documents
--       together, records the registered name (#374), and asks for no bank
--       account (#671)
--   C2  a company with no SSM/ROS document raises P0001 and rolls back WHOLLY —
--       the name stays free
--   C3  an approved organization's name raises NAME_TAKEN, not a raw unique
--       violation
--   C4  an individual's registration_number is normalised to NULL
--   C5  the registry document must MATCH the entity: a company with only an
--       ROS document, or a society with only an SSM one, raises
--       ENTITY_DOCS_REQUIRED
--   A1  audit snapshots redact account_number and storage_path, and carry the
--       organization_id
--   R1  pending applications can share a name (any case); the first approval
--       takes it, and approving another raises NAME_TAKEN (#582)
--   R2  rejecting deactivates a bank account an application from before #671
--       came with, and records the event; amending and resubmitting keeps the
--       chosen documents, drops the rest (returning their paths), adds new
--       ones, re-stamps the agreement and returns the application to pending,
--       without reactivating that account (#671); a new registered name
--       replaces the old one and a blank one keeps it (#374)
--   R3  resubmit refuses: another user's application, one that isn't rejected,
--       an approved organization's name, and documents that don't match the
--       entity (another application's document ids don't count); a refusal
--       changes nothing
--   R4  a rejected application cannot be approved until it is resubmitted, and
--       every submission and decision is in organization_application_events
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user        uuid;
  v_admin       uuid;
  v_org         uuid;
  v_org2        uuid;
  v_result      jsonb;
  v_first_id    uuid;
  v_id          uuid;
  v_count       integer;
  v_status      text;
  v_verified_at timestamptz;
  v_reg_no      text;
  v_snapshot    jsonb;
  v_audit_org   uuid;
  v_user2       uuid;
  v_org_a       uuid;
  v_org_b       uuid;
  v_bank_before uuid;
  v_doc_keep    uuid;
  v_doc_drop    uuid;
BEGIN
  v_user := test.account('onboarding@test.local', 'On', 'Boarding', gen_random_uuid());

  INSERT INTO organizations (name, created_by, entity_type)
    VALUES ('ONBOARDING ORG', v_user, 'individual')
    RETURNING id INTO v_org;
  PERFORM test.grant(v_user, 'owner', v_org);
  v_admin := test.admin();

  -- ---- B1: unknown organization -------------------------------------------
  BEGIN
    PERFORM set_organization_bank_account(
      gen_random_uuid(), 'MBBEMYKL', 'Maybank', 'Nobody', '1234567890', v_user);
    RAISE EXCEPTION 'B1 FAIL: accepted a bank account for a non-existent organization';
  EXCEPTION
    WHEN sqlstate 'P0002' THEN
      RAISE NOTICE 'B1 PASS — unknown organization rejected with P0002';
  END;

  -- ---- B2: first save ------------------------------------------------------
  v_result := set_organization_bank_account(
    v_org, 'MBBEMYKL', 'Maybank', 'Onboarding Org', '1234567890', v_user);

  IF (v_result->>'changed')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'B2 FAIL: first save reported changed=false';
  END IF;
  IF v_result->>'status' <> 'pending' THEN
    RAISE EXCEPTION 'B2 FAIL: first save landed as %', v_result->>'status';
  END IF;
  IF v_result->>'account_number_last4' <> '7890' THEN
    RAISE EXCEPTION 'B2 FAIL: last4 = %', v_result->>'account_number_last4';
  END IF;
  IF v_result ? 'account_number' THEN
    RAISE EXCEPTION 'B2 FAIL: the RPC returned the full account number';
  END IF;

  v_first_id := (v_result->>'id')::uuid;

  SELECT count(*) INTO v_count
    FROM organization_bank_accounts WHERE organization_id = v_org AND is_active;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'B2 FAIL: % active rows after the first save', v_count;
  END IF;
  RAISE NOTICE 'B2 PASS — first save inserts one active pending row';

  -- ---- B3: unchanged re-save of a VERIFIED row is a no-op ------------------
  -- Phase 4 (#519) is what sets this; forced here so the rule can be tested.
  UPDATE organization_bank_accounts
    SET status = 'verified', verified_at = now()
    WHERE id = v_first_id;

  v_result := set_organization_bank_account(
    v_org, 'MBBEMYKL', 'Maybank', 'Onboarding Org', '1234567890', v_user);

  IF (v_result->>'changed')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'B3 FAIL: an unchanged re-save reported changed=true';
  END IF;
  IF (v_result->>'id')::uuid <> v_first_id THEN
    RAISE EXCEPTION 'B3 FAIL: the verified row was replaced';
  END IF;

  SELECT status::text, verified_at INTO v_status, v_verified_at
    FROM organization_bank_accounts WHERE id = v_first_id;
  IF v_status <> 'verified' OR v_verified_at IS NULL THEN
    RAISE EXCEPTION 'B3 FAIL: verification destroyed by a cosmetic re-save (%, %)',
      v_status, v_verified_at;
  END IF;
  RAISE NOTICE 'B3 PASS — unchanged re-save keeps an existing verification';

  -- ---- B4: unchanged re-save of a PENDING row is also a no-op --------------
  -- The row id IS the CHIP Send `reference` for an in-flight registration;
  -- superseding it would orphan that attempt for no gain.
  UPDATE organization_bank_accounts
    SET status = 'pending', verified_at = NULL
    WHERE id = v_first_id;

  v_result := set_organization_bank_account(
    v_org, 'MBBEMYKL', 'Maybank', 'Onboarding Org', '1234567890', v_user);

  IF (v_result->>'changed')::boolean IS NOT FALSE
     OR (v_result->>'id')::uuid <> v_first_id THEN
    RAISE EXCEPTION 'B4 FAIL: an unchanged pending row was superseded';
  END IF;
  RAISE NOTICE 'B4 PASS — unchanged re-save leaves an in-flight verification alone';

  -- ---- B5: unchanged re-save of a REJECTED row DOES supersede -------------
  UPDATE organization_bank_accounts
    SET status = 'rejected', rejection_reason = 'name mismatch'
    WHERE id = v_first_id;

  v_result := set_organization_bank_account(
    v_org, 'MBBEMYKL', 'Maybank', 'Onboarding Org', '1234567890', v_user);

  IF (v_result->>'changed')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'B5 FAIL: a rejected account could not be retried';
  END IF;
  IF (v_result->>'id')::uuid = v_first_id THEN
    RAISE EXCEPTION 'B5 FAIL: the retry reused the rejected row (and its CHIP reference)';
  END IF;

  v_first_id := (v_result->>'id')::uuid;
  RAISE NOTICE 'B5 PASS — an unchanged retry after rejection gets a fresh row';

  -- ---- B6: a changed save supersedes --------------------------------------
  v_result := set_organization_bank_account(
    v_org, 'CIBBMYKL', 'CIMB Bank', 'Onboarding Org', '9998887776', v_user);

  v_id := (v_result->>'id')::uuid;
  IF v_id = v_first_id THEN
    RAISE EXCEPTION 'B6 FAIL: changed details were written into the existing row';
  END IF;
  IF v_result->>'status' <> 'pending' THEN
    RAISE EXCEPTION 'B6 FAIL: changed details did not reset the status (%)',
      v_result->>'status';
  END IF;

  SELECT count(*) INTO v_count
    FROM organization_bank_accounts WHERE organization_id = v_org AND is_active;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'B6 FAIL: % active rows after a change (expected exactly 1)', v_count;
  END IF;

  -- History is the point: a payout must be able to name the account it went to.
  SELECT count(*) INTO v_count
    FROM organization_bank_accounts WHERE organization_id = v_org AND NOT is_active;
  IF v_count < 1 THEN
    RAISE EXCEPTION 'B6 FAIL: the superseded row was not retained';
  END IF;
  RAISE NOTICE 'B6 PASS — a change supersedes, resets to pending, and keeps history';

  -- ---- B7: one account, one active destination ----------------------------
  INSERT INTO organizations (name, created_by, entity_type)
    VALUES ('ONBOARDING ORG TWO', v_user, 'individual')
    RETURNING id INTO v_org2;
  PERFORM test.grant(v_user, 'owner', v_org2);

  BEGIN
    PERFORM set_organization_bank_account(
      v_org2, 'CIBBMYKL', 'CIMB Bank', 'Someone Else', '9998887776', v_user);
    RAISE EXCEPTION 'B7 FAIL: two organizations share one active payout destination';
  EXCEPTION
    WHEN unique_violation THEN
      RAISE NOTICE 'B7 PASS — payout redirection blocked by uniq_active_bank_destination';
  END;

  -- ---- B8: reusable once the first org supersedes it ----------------------
  PERFORM set_organization_bank_account(
    v_org, 'PBBEMYKL', 'Public Bank', 'Onboarding Org', '5554443332', v_user);

  PERFORM set_organization_bank_account(
    v_org2, 'CIBBMYKL', 'CIMB Bank', 'Someone Else', '9998887776', v_user);
  RAISE NOTICE 'B8 PASS — a released account can be claimed by another organization';

  -- ---- C1: the application transaction ------------------------------------
  v_result := create_organization_application(
    p_created_by          => v_user,
    p_name                => 'ONBOARDING APPLICANT',
    p_email               => 'applicant@test.local',
    p_entity_type         => 'society',
    p_agreement_version   => '2026-08-02',
    p_documents           => '[{"doc_type":"ros","storage_path":"users/x/org-kyb/ros.pdf","original_filename":"ros.pdf"}]'::jsonb,
    p_registration_number => 'PPM-001-14-01012020',
    p_registered_name     => '  Persatuan Catur Onboarding  '
  );

  v_id := (v_result->>'id')::uuid;

  IF (SELECT registered_name FROM organization_registered_names WHERE organization_id = v_id)
     IS DISTINCT FROM 'Persatuan Catur Onboarding' THEN
    RAISE EXCEPTION 'C1 FAIL: registered name not recorded (trimmed)';
  END IF;

  SELECT count(*) INTO v_count
    FROM organization_bank_accounts WHERE organization_id = v_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'C1 FAIL: application created % bank accounts (expected none, #671)', v_count;
  END IF;

  SELECT count(*) INTO v_count
    FROM organization_documents WHERE organization_id = v_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'C1 FAIL: application created % documents', v_count;
  END IF;

  SELECT agreement_version INTO v_status FROM organizations WHERE id = v_id;
  IF v_status <> '2026-08-02' THEN
    RAISE EXCEPTION 'C1 FAIL: agreement not stamped (%)', v_status;
  END IF;
  RAISE NOTICE 'C1 PASS — org, documents and agreement in one transaction, no bank account';

  -- ---- C2: entity rule, and total rollback --------------------------------
  BEGIN
    PERFORM create_organization_application(
      p_created_by        => v_user,
      p_name              => 'ROLLBACK ORG',
      p_email             => 'rollback@test.local',
      p_entity_type       => 'company',
      p_agreement_version => '2026-08-02',
      -- A company must supply an SSM/ROS document; this is neither.
      p_documents         => '[{"doc_type":"other","storage_path":"users/x/org-kyb/misc.pdf"}]'::jsonb,
      p_registration_number => '202001234567'
    );
    -- assert_failure (P0004), NOT the default P0001: the handler below catches
    -- P0001, and a FAIL raised with that code would be swallowed by the very
    -- assertion it is reporting on.
    RAISE EXCEPTION 'C2 FAIL: a company was accepted with no SSM/ROS document'
      USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED%' THEN
        RAISE EXCEPTION 'C2 FAIL: unexpected P0001 — %', SQLERRM;
      END IF;
  END;

  -- The whole point: the name must still be available for the retry.
  SELECT count(*) INTO v_count
    FROM organizations WHERE lower(name) = 'rollback org' AND deleted_at IS NULL;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'C2 FAIL: the failed application left an organization behind';
  END IF;
  RAISE NOTICE 'C2 PASS — a rejected application rolls back wholly, name stays free';

  -- ---- C5: the registry document must match the entity ---------------------
  BEGIN
    PERFORM create_organization_application(
      p_created_by        => v_user,
      p_name              => 'WRONG REGISTRY CO',
      p_email             => 'wrongreg-co@test.local',
      p_entity_type       => 'company',
      p_agreement_version => '2026-08-02',
      p_documents         => '[{"doc_type":"ros","storage_path":"users/x/org-kyb/ros.pdf"}]'::jsonb,
      p_registration_number => '202001234567'
    );
    RAISE EXCEPTION 'C5 FAIL: a company was accepted with only an ROS document'
      USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED: a company must supply an SSM document%' THEN
        RAISE EXCEPTION 'C5 FAIL: unexpected P0001 for company — %', SQLERRM;
      END IF;
  END;

  BEGIN
    PERFORM create_organization_application(
      p_created_by        => v_user,
      p_name              => 'WRONG REGISTRY SOC',
      p_email             => 'wrongreg-soc@test.local',
      p_entity_type       => 'society',
      p_agreement_version => '2026-08-02',
      p_documents         => '[{"doc_type":"ssm","storage_path":"users/x/org-kyb/ssm.pdf"}]'::jsonb,
      p_registration_number => 'PPM-001-14-01012020'
    );
    RAISE EXCEPTION 'C5 FAIL: a society was accepted with only an SSM document'
      USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED: a society must supply an ROS document%' THEN
        RAISE EXCEPTION 'C5 FAIL: unexpected P0001 for society — %', SQLERRM;
      END IF;
  END;
  RAISE NOTICE 'C5 PASS — the wrong registry''s document is rejected for both entity types';

  -- ---- C3: duplicate name --------------------------------------------------
  -- Only an approved organization holds its name (#582), so approve C1's first.
  PERFORM review_organization_application(v_id, v_admin, 'approve', NULL);
  BEGIN
    PERFORM create_organization_application(
      p_created_by        => v_user,
      -- Case-insensitive: idx_organizations_name_active is on lower(name).
      p_name              => 'onboarding applicant',
      p_email             => 'dupe@test.local',
      p_entity_type       => 'individual',
      p_agreement_version => '2026-08-02',
      p_documents         => '[{"doc_type":"identity_document","storage_path":"users/x/org-kyb/id.pdf"}]'::jsonb
    );
    RAISE EXCEPTION 'C3 FAIL: a duplicate organization name was accepted'
      USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'NAME_TAKEN%' THEN
        RAISE EXCEPTION 'C3 FAIL: expected NAME_TAKEN, got — %', SQLERRM;
      END IF;
      RAISE NOTICE 'C3 PASS — duplicate name surfaces as NAME_TAKEN, not a raw 23505';
  END;

  -- ---- C4: an individual has no registration number ------------------------
  v_result := create_organization_application(
    p_created_by          => v_user,
    p_name                => 'SOLE ORGANIZER',
    p_email               => 'sole@test.local',
    p_entity_type         => 'individual',
    p_agreement_version   => '2026-08-02',
    p_documents           => '[{"doc_type":"identity_document","storage_path":"users/x/org-kyb/id.pdf"}]'::jsonb,
    -- Supplied but meaningless for an individual; must not be stored.
    p_registration_number => 'PPM-999'
  );

  SELECT registration_number INTO v_reg_no
    FROM organizations WHERE id = (v_result->>'id')::uuid;
  IF v_reg_no IS NOT NULL THEN
    RAISE EXCEPTION 'C4 FAIL: an individual stored registration_number = %', v_reg_no;
  END IF;
  RAISE NOTICE 'C4 PASS — an individual organizer has no registration number';

  -- ---- A1: audit snapshots are redacted and org-scoped ---------------------
  -- audit_logs outlives the row it copied, so an unredacted snapshot is a
  -- retained bank number and a retained capability string.
  SELECT new_data, organization_id INTO v_snapshot, v_audit_org
    FROM audit_logs
    WHERE table_name = 'organization_bank_accounts'
    ORDER BY id DESC LIMIT 1;

  IF v_snapshot IS NULL THEN
    RAISE EXCEPTION 'A1 FAIL: no audit row written for organization_bank_accounts';
  END IF;
  IF v_snapshot->>'account_number' NOT LIKE '****%' THEN
    RAISE EXCEPTION 'A1 FAIL: account_number stored verbatim in audit_logs (%)',
      v_snapshot->>'account_number';
  END IF;
  IF v_audit_org IS NULL THEN
    RAISE EXCEPTION 'A1 FAIL: bank account audit row has no organization_id';
  END IF;

  SELECT new_data, organization_id INTO v_snapshot, v_audit_org
    FROM audit_logs
    WHERE table_name = 'organization_documents'
    ORDER BY id DESC LIMIT 1;

  IF v_snapshot IS NULL THEN
    RAISE EXCEPTION 'A1 FAIL: no audit row written for organization_documents';
  END IF;
  IF v_snapshot->>'storage_path' NOT LIKE '****%' THEN
    RAISE EXCEPTION 'A1 FAIL: storage_path stored verbatim in audit_logs (%)',
      v_snapshot->>'storage_path';
  END IF;
  IF v_audit_org IS NULL THEN
    RAISE EXCEPTION 'A1 FAIL: document audit row has no organization_id';
  END IF;
  RAISE NOTICE 'A1 PASS — account_number and storage_path redacted, org-scoped';

  -- ---- R1: pending applications can share a name (#582) -------------------
  v_user2 := test.account('second-applicant@test.local', 'Second', 'Applicant', gen_random_uuid());

  v_result := create_organization_application(
    p_created_by        => v_user,
    p_name              => 'Shared Name Chess',
    p_email             => 'shared-a@test.local',
    p_entity_type       => 'individual',
    p_agreement_version => '2026-08-02',
    p_documents         => '[{"doc_type":"identity_document","storage_path":"users/x/org-kyb/a.pdf"}]'::jsonb
  );
  v_org_a := (v_result->>'id')::uuid;

  -- Another user, same name in another case: accepted while the first is pending.
  v_result := create_organization_application(
    p_created_by        => v_user2,
    p_name              => 'SHARED NAME CHESS',
    p_email             => 'shared-b@test.local',
    p_entity_type       => 'individual',
    p_agreement_version => '2026-08-02',
    p_documents         => '[{"doc_type":"identity_document","storage_path":"users/y/org-kyb/b.pdf"}]'::jsonb
  );
  v_org_b := (v_result->>'id')::uuid;

  PERFORM review_organization_application(v_org_a, v_admin, 'approve', NULL);

  BEGIN
    PERFORM review_organization_application(v_org_b, v_admin, 'approve', NULL);
    RAISE EXCEPTION 'R1 FAIL: two organizations were approved under one name'
      USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'NAME_TAKEN%' THEN
        RAISE EXCEPTION 'R1 FAIL: expected NAME_TAKEN approving the second, got — %', SQLERRM;
      END IF;
  END;
  IF (SELECT approval_status FROM organizations WHERE id = v_org_b) <> 'pending' THEN
    RAISE EXCEPTION 'R1 FAIL: the refused approval changed the second application';
  END IF;
  RAISE NOTICE 'R1 PASS — pending names are shared; only the first approval takes the name';

  -- ---- R2: reject, then amend and resubmit ---------------------------------
  -- An application from before #671 came with a payout account.
  PERFORM test.grant(v_user2, 'owner', v_org_b);
  PERFORM set_organization_bank_account(
    v_org_b, 'RHBBMYKL', 'RHB Bank', 'Shared B', '8889990002', v_user2);

  -- The second applicant is told the name is taken, and fixes it.
  PERFORM review_organization_application(v_org_b, v_admin, 'reject', 'Name already used by an approved organizer');

  IF EXISTS (SELECT 1 FROM organization_bank_accounts WHERE organization_id = v_org_b AND is_active) THEN
    RAISE EXCEPTION 'R2 FAIL: rejecting left the application''s bank account active';
  END IF;
  SELECT id INTO v_bank_before FROM organization_bank_accounts WHERE organization_id = v_org_b;

  -- Give it a second document, so one can be kept and one dropped.
  INSERT INTO organization_documents (organization_id, doc_type, storage_path, uploaded_by)
    VALUES (v_org_b, 'other', 'users/y/org-kyb/old-other.pdf', v_user2)
    RETURNING id INTO v_doc_drop;
  SELECT id INTO v_doc_keep FROM organization_documents
    WHERE organization_id = v_org_b AND doc_type = 'identity_document';

  v_result := resubmit_organization_application(
    p_org_id            => v_org_b,
    p_user_id           => v_user2,
    p_name              => 'Shared Name Chess Club',
    p_email             => 'shared-b@test.local',
    p_entity_type       => 'individual',
    p_agreement_version => '2026-11-20',
    p_keep_document_ids => ARRAY[v_doc_keep],
    p_new_documents     => '[{"doc_type":"authorization_letter","storage_path":"users/y/org-kyb/letter.pdf","original_filename":"letter.pdf"}]'::jsonb,
    p_registered_name   => 'Second Applicant'
  );

  IF (SELECT registered_name FROM organization_registered_names WHERE organization_id = v_org_b)
     IS DISTINCT FROM 'Second Applicant' THEN
    RAISE EXCEPTION 'R2 FAIL: the amended registered name was not saved';
  END IF;

  SELECT approval_status::text INTO v_status FROM organizations WHERE id = v_org_b;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'R2 FAIL: resubmitted application is %, not pending', v_status;
  END IF;
  IF EXISTS (
    SELECT 1 FROM organizations WHERE id = v_org_b
      AND (rejection_reason IS NOT NULL OR reviewed_by IS NOT NULL OR reviewed_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'R2 FAIL: the rejection was not cleared on resubmit';
  END IF;
  IF (SELECT name FROM organizations WHERE id = v_org_b) <> 'Shared Name Chess Club'
     OR (SELECT agreement_version FROM organizations WHERE id = v_org_b) <> '2026-11-20' THEN
    RAISE EXCEPTION 'R2 FAIL: the amended name or agreement version was not saved';
  END IF;

  -- The old account stays deactivated, even though an older app version
  -- asked to keep it (#671); the organization adds one after approval.
  SELECT count(*) INTO v_count
    FROM organization_bank_accounts
    WHERE organization_id = v_org_b AND is_active;
  IF v_count <> 0 OR NOT EXISTS (
    SELECT 1 FROM organization_bank_accounts WHERE id = v_bank_before AND NOT is_active
  ) THEN
    RAISE EXCEPTION 'R2 FAIL: resubmitting reactivated a bank account (% active rows)', v_count;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM organization_documents WHERE id = v_doc_keep)
     OR EXISTS (SELECT 1 FROM organization_documents WHERE id = v_doc_drop)
     OR NOT EXISTS (SELECT 1 FROM organization_documents
                     WHERE organization_id = v_org_b AND storage_path = 'users/y/org-kyb/letter.pdf') THEN
    RAISE EXCEPTION 'R2 FAIL: documents not kept, dropped and added as asked';
  END IF;
  IF v_result->'removed_storage_paths' <> '["users/y/org-kyb/old-other.pdf"]'::jsonb THEN
    RAISE EXCEPTION 'R2 FAIL: removed paths returned as %', v_result->'removed_storage_paths';
  END IF;
  RAISE NOTICE 'R2 PASS — amended and resubmitted: documents kept/dropped/added, back to pending, no bank account';

  -- ---- R3: what resubmit refuses -------------------------------------------
  PERFORM review_organization_application(v_org_b, v_admin, 'reject', 'Second look');

  -- Another user's application.
  BEGIN
    PERFORM resubmit_organization_application(
      p_org_id => v_org_b, p_user_id => v_user, p_name => 'Hijack',
      p_email => 'x@test.local', p_entity_type => 'individual',
      p_agreement_version => '2026-11-20',
      p_keep_document_ids => ARRAY[v_doc_keep], p_new_documents => '[]'::jsonb);
    RAISE EXCEPTION 'R3 FAIL: another user resubmitted the application' USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0002' THEN
      IF SQLERRM NOT LIKE 'APPLICATION_NOT_FOUND%' THEN
        RAISE EXCEPTION 'R3 FAIL: expected APPLICATION_NOT_FOUND, got — %', SQLERRM;
      END IF;
  END;

  -- An application that isn't rejected (approved, here).
  BEGIN
    PERFORM resubmit_organization_application(
      p_org_id => v_org_a, p_user_id => v_user, p_name => 'Shared Name Chess',
      p_email => 'shared-a@test.local', p_entity_type => 'individual',
      p_agreement_version => '2026-11-20',
      p_keep_document_ids => '{}', p_new_documents => '[]'::jsonb);
    RAISE EXCEPTION 'R3 FAIL: an approved application was resubmitted' USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'APPLICATION_NOT_REJECTED%' THEN
        RAISE EXCEPTION 'R3 FAIL: expected APPLICATION_NOT_REJECTED, got — %', SQLERRM;
      END IF;
  END;

  -- An approved organization's name.
  BEGIN
    PERFORM resubmit_organization_application(
      p_org_id => v_org_b, p_user_id => v_user2, p_name => 'shared name chess',
      p_email => 'shared-b@test.local', p_entity_type => 'individual',
      p_agreement_version => '2026-11-20',
      p_keep_document_ids => ARRAY[v_doc_keep], p_new_documents => '[]'::jsonb);
    RAISE EXCEPTION 'R3 FAIL: resubmitted under an approved organization''s name' USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'NAME_TAKEN%' THEN
        RAISE EXCEPTION 'R3 FAIL: expected NAME_TAKEN, got — %', SQLERRM;
      END IF;
  END;

  -- Documents that don't satisfy the entity: keeping another application's
  -- identity document doesn't count, it is ignored.
  BEGIN
    PERFORM resubmit_organization_application(
      p_org_id => v_org_b, p_user_id => v_user2, p_name => 'Shared Name Chess Club',
      p_email => 'shared-b@test.local', p_entity_type => 'individual',
      p_agreement_version => '2026-11-20',
      p_keep_document_ids => ARRAY(SELECT id FROM organization_documents WHERE organization_id = v_org_a),
      p_new_documents => '[{"doc_type":"other","storage_path":"users/y/org-kyb/x.pdf"}]'::jsonb);
    RAISE EXCEPTION 'R3 FAIL: resubmitted with no identity document' USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED%' THEN
        RAISE EXCEPTION 'R3 FAIL: expected ENTITY_DOCS_REQUIRED, got — %', SQLERRM;
      END IF;
  END;

  IF (SELECT approval_status FROM organizations WHERE id = v_org_b) <> 'rejected'
     OR NOT EXISTS (SELECT 1 FROM organization_documents WHERE id = v_doc_keep) THEN
    RAISE EXCEPTION 'R3 FAIL: a refused resubmission changed the application';
  END IF;
  RAISE NOTICE 'R3 PASS — resubmit refuses other users, non-rejected, taken names and bad documents';

  -- ---- R4: approval waits for the resubmission; the history is kept --------
  BEGIN
    PERFORM review_organization_application(v_org_b, v_admin, 'approve', NULL);
    RAISE EXCEPTION 'R4 FAIL: a rejected application was approved' USING ERRCODE = 'assert_failure';
  EXCEPTION
    WHEN sqlstate 'P0001' THEN
      IF SQLERRM NOT LIKE 'APPLICATION_REJECTED%' THEN
        RAISE EXCEPTION 'R4 FAIL: expected APPLICATION_REJECTED, got — %', SQLERRM;
      END IF;
  END;

  -- Resubmit, then approve. It is approved with no payout account; the
  -- organization adds one in its settings afterwards (#671).
  PERFORM resubmit_organization_application(
    p_org_id => v_org_b, p_user_id => v_user2, p_name => 'Shared Name Chess Club',
    p_email => 'shared-b@test.local', p_entity_type => 'individual',
    p_agreement_version => '2026-11-20',
    p_keep_document_ids => ARRAY[v_doc_keep], p_new_documents => '[]'::jsonb);
  PERFORM review_organization_application(v_org_b, v_admin, 'approve', NULL);

  IF (SELECT approval_status FROM organizations WHERE id = v_org_b) <> 'approved'
     OR EXISTS (SELECT 1 FROM organization_bank_accounts
                 WHERE organization_id = v_org_b AND is_active) THEN
    RAISE EXCEPTION 'R4 FAIL: expected an approved organization with no active bank account';
  END IF;
  -- No registered name given on this resubmission: the one on file stays.
  IF (SELECT registered_name FROM organization_registered_names WHERE organization_id = v_org_b)
     IS DISTINCT FROM 'Second Applicant' THEN
    RAISE EXCEPTION 'R4 FAIL: a resubmission without a registered name cleared the one on file';
  END IF;

  -- now() is fixed for the whole test transaction, so every event has the same
  -- timestamp: compare them sorted, not in the order they happened.
  SELECT string_agg(e, ',' ORDER BY e) INTO v_status
    FROM (SELECT event::text || COALESCE(':' || reason, '') AS e
            FROM organization_application_events
           WHERE organization_id = v_org_b) h;
  IF v_status <> 'approved,rejected:Name already used by an approved organizer,rejected:Second look,resubmitted,resubmitted,submitted' THEN
    RAISE EXCEPTION 'R4 FAIL: unexpected application history — %', v_status;
  END IF;
  RAISE NOTICE 'R4 PASS — approval waits for the resubmission, and the full history is recorded';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
