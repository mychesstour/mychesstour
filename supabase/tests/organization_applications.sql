-- =============================================================================
-- Regression test: organization_applications (#1095).
--
-- An organizer application is append-only: a resubmission is a new row, and
-- once reviewed a row never changes again.
--
-- Covers:
--   A1  the CHECKs: a registration number from every entity type but an
--       independent organizer or an institution; a review note on a rejection
--       and none while pending; reviewed_at exactly when reviewed, never
--       before submission; reviewed_by only with reviewed_at; a company's
--       number is 12 digits (#1174)
--   A2  one active (pending or approved) application per organization; a
--       rejected one doesn't count, so a resubmission can follow it
--   A3  guard_review: only a pending row's review columns change; a reviewed
--       row is frozen; no row is deleted (55000 APPLICATION_IMMUTABLE)
--   A4  foreign key actions still pass the guard: a submitter's or reviewer's
--       account going clears the column, and the organization's hard delete
--       takes its applications with it
--   A5  every change is audited
--   A6  reads: an applicant sees their own submissions and nobody else's;
--       admins holding platform.org_application.read see all; anyone else,
--       signed in or not, sees none; clients write nothing
--   A7  an applicant sees the organization they applied for while it is under
--       review, not someone else's, and not once it is soft-deleted
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_owner_auth uuid := gen_random_uuid();
  v_owner      uuid;
  v_admin      uuid;
  v_reviewer   uuid;
  v_org        uuid;
  v_first      integer;
  v_second     integer;
  v_count      integer;
  v_outsider   uuid;
  v_other      uuid;
  v_other_org  uuid;
  v_type       org_entity_type;
  v_number     text;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  v_owner := test.account('applicant@gmail.com', 'Aisha', 'Applicant', v_owner_auth);
  v_admin := test.admin();
  v_reviewer := test.account('reviewer@gmail.com', 'Rui', 'Reviewer');
  v_org := test.organization('APPLICATION ORG', false, v_owner);

  -- ---- A1: the CHECKs ------------------------------------------------------
  FOREACH v_type IN ARRAY ARRAY['sports_body', 'company', 'society']::org_entity_type[] LOOP
    BEGIN
      INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
        VALUES (v_org, 'Persatuan Catur', v_type, v_owner);
      RAISE EXCEPTION 'A1 FAIL: a % applied with no registration number', v_type;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM NOT LIKE '%chk_organization_applications_registration_number%' THEN RAISE; END IF;
    END;
  END LOOP;

  INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
    VALUES (v_org, 'Sekolah Catur', 'institution', v_owner)
    RETURNING id INTO v_first;
  UPDATE organization_applications
     SET status = 'rejected', review_note = 'Letterhead missing',
         reviewed_at = now(), reviewed_by = v_admin
   WHERE id = v_first;
  INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
    VALUES (v_org, 'Aisha Applicant', 'independent', v_owner)
    RETURNING id INTO v_second;

  BEGIN
    UPDATE organization_applications SET status = 'rejected', reviewed_at = now() WHERE id = v_second;
    RAISE EXCEPTION 'A1 FAIL: a rejection with no review note';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_applications_review_note%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_applications SET review_note = 'Early note' WHERE id = v_second;
    RAISE EXCEPTION 'A1 FAIL: a review note while pending';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_applications_review_note%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_applications SET status = 'approved' WHERE id = v_second;
    RAISE EXCEPTION 'A1 FAIL: approved with no reviewed_at';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_applications_reviewed_at%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_applications SET reviewed_by = v_admin WHERE id = v_second;
    RAISE EXCEPTION 'A1 FAIL: reviewed_by with no reviewed_at';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_applications_reviewed_%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_applications
       SET status = 'approved', reviewed_at = submitted_at - interval '1 minute'
     WHERE id = v_second;
    RAISE EXCEPTION 'A1 FAIL: reviewed before it was submitted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_applications_reviewed_after_submitted%' THEN RAISE; END IF;
  END;
  FOREACH v_number IN ARRAY ARRAY['1234567-X', '20200101234', '2020010123456', '2020 0101 2345'] LOOP
    BEGIN
      INSERT INTO organization_applications (organization_id, registered_name, registration_number, entity_type, submitted_by)
        VALUES (test.organization('NUMBER ORG ' || v_number, false, v_owner), 'Number Sdn Bhd', v_number, 'company', v_owner);
      RAISE EXCEPTION 'A1 FAIL: a company applied with %', v_number;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM NOT LIKE '%chk_organization_applications_company_registration_number%' THEN RAISE; END IF;
    END;
  END LOOP;
  RAISE NOTICE 'A1 PASS — registration numbers, review notes and review stamps are checked';

  -- ---- A2: one active application per organization -------------------------
  BEGIN
    INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
      VALUES (v_org, 'Aisha Applicant', 'independent', v_owner);
    RAISE EXCEPTION 'A2 FAIL: a second pending application';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_organization_applications_one_active%' THEN RAISE; END IF;
  END;
  UPDATE organization_applications
     SET status = 'approved', reviewed_at = now(), reviewed_by = v_reviewer
   WHERE id = v_second;
  BEGIN
    INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
      VALUES (v_org, 'Aisha Applicant', 'independent', v_owner);
    RAISE EXCEPTION 'A2 FAIL: a pending application beside an approved one';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'A2 PASS — one pending or approved application; a rejected one leaves room';

  -- ---- A3: the guard ---------------------------------------------------------
  BEGIN
    UPDATE organization_applications SET review_note = 'Changed my mind' WHERE id = v_first;
    RAISE EXCEPTION 'A3 FAIL: a rejected application''s note changed';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM NOT LIKE 'APPLICATION_IMMUTABLE:%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_applications SET status = 'rejected', review_note = 'Revoked' WHERE id = v_second;
    RAISE EXCEPTION 'A3 FAIL: an approved application was rejected afterwards';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM organization_applications WHERE id = v_first;
    RAISE EXCEPTION 'A3 FAIL: an application was deleted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;

  INSERT INTO organization_applications (organization_id, registered_name, registration_number, entity_type, submitted_by)
    VALUES (test.organization('GUARD ORG', false, v_owner), 'Guard Sdn Bhd', '202001234567', 'company', v_owner)
    RETURNING id INTO v_count;
  BEGIN
    UPDATE organization_applications SET registered_name = 'Renamed Sdn Bhd' WHERE id = v_count;
    RAISE EXCEPTION 'A3 FAIL: a pending application''s submitted fields changed';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  RAISE NOTICE 'A3 PASS — only a pending review changes; nothing is deleted';

  -- ---- A4: foreign key actions pass the guard --------------------------------
  DELETE FROM users WHERE id = v_reviewer;
  IF EXISTS (SELECT 1 FROM organization_applications WHERE id = v_second AND reviewed_by IS NOT NULL) THEN
    RAISE EXCEPTION 'A4 FAIL: reviewed_by kept a deleted account';
  END IF;
  DELETE FROM organizations WHERE id = v_org;
  IF EXISTS (SELECT 1 FROM organization_applications WHERE organization_id = v_org) THEN
    RAISE EXCEPTION 'A4 FAIL: applications outlived their organization';
  END IF;
  RAISE NOTICE 'A4 PASS — account deletion clears the actor; the organization takes its applications';

  -- ---- A5: audited -------------------------------------------------------------
  SELECT count(*) INTO v_count FROM audit_logs
   WHERE table_name = 'organization_applications' AND record_id = v_first::text;
  IF v_count < 3 THEN
    RAISE EXCEPTION 'A5 FAIL: % audit rows for an application inserted, reviewed and cascaded away', v_count;
  END IF;
  RAISE NOTICE 'A5 PASS — every change audited';

  -- ---- A6: reads ---------------------------------------------------------------
  v_org := test.organization('READ ORG', false, v_owner);
  INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
    VALUES (v_org, 'Aisha Applicant', 'independent', v_owner);
  v_other := test.account('other.applicant@gmail.com', 'Omar', 'Other');
  v_other_org := test.organization('OTHER READ ORG', false, v_other);
  INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
    VALUES (v_other_org, 'Omar Other', 'independent', v_other);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_applications WHERE organization_id IN (v_org, v_other_org);
  RESET ROLE;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'A6 FAIL: the applicant reads % applications, not their own one', v_count;
  END IF;
  SET LOCAL ROLE authenticated;
  IF EXISTS (SELECT 1 FROM organization_applications WHERE submitted_by IS DISTINCT FROM v_owner) THEN
    RAISE EXCEPTION 'A6 FAIL: the applicant reads someone else''s application';
  END IF;
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO organization_applications (organization_id, registered_name, entity_type, submitted_by)
      VALUES (v_org, 'Client Write', 'independent', v_owner);
    RAISE EXCEPTION 'A6 FAIL: a client inserted an application';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_applications WHERE organization_id IN (v_org, v_other_org);
  RESET ROLE;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'A6 FAIL: the admin reads % of 2 applications', v_count;
  END IF;

  v_outsider := test.account('no.application@gmail.com', 'Nora', 'None');
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_applications;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'A6 FAIL: an account with no application reads %', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_count FROM organization_applications;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'A6 FAIL: a visitor reads % applications', v_count;
  END IF;
  RAISE NOTICE 'A6 PASS — applicants read their own, admins all; clients write none';

  -- ---- A7: the organization under review ---------------------------------------
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organizations WHERE id IN (v_org, v_other_org);
  IF v_count <> 1 OR NOT EXISTS (SELECT 1 FROM organizations WHERE id = v_org) THEN
    RESET ROLE;
    RAISE EXCEPTION 'A7 FAIL: the applicant reads % organizations under review, not their own one', v_count;
  END IF;
  RESET ROLE;
  UPDATE organizations SET deleted_at = now() WHERE id = v_org;
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organizations WHERE id = v_org;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'A7 FAIL: the applicant reads a soft-deleted organization';
  END IF;
  RAISE NOTICE 'A7 PASS — an applicant reads their own organization under review';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
