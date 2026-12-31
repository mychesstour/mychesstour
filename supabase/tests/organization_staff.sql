-- =============================================================================
-- Regression test: organization_staff (#1099), the permission helpers over
-- it, the read policies that moved here, review_organization_application,
-- and replacing a bank account through set_organization_bank_account.
--
-- Covers:
--   P1  has_org_permission_for_user / has_org_permission follow the staff
--       row's role (owner: bank_account.read; admin: pricing_plan.read but
--       not bank_account.read); is_org_member; outsiders get nothing
--   P2  reads: staff see their organization (approved or not, but not
--       soft-deleted; a platform admin sees that too) and its staff;
--       the owner sees its bank accounts, documents, pricing plans and
--       org-scoped audit logs; an admin sees the plans only; an outsider
--       sees none of it
--   V1  approve: the application approved with the reviewer, approved_at and
--       a slug set ('Apply' becomes apply-2), the applicant made owner, and a
--       sports_body plan for a verified sports body
--   V2  approving again is a no-op (already_reviewed)
--   V3  an unverified sports body, or a verified "sports body" that applied
--       as a company, gets the standard plan
--   V4  pending applications can share a name; the first approval takes it
--       and the second raises NAME_TAKEN
--   V5  reject needs a note (22023) and records it; a rejected application
--       can't be approved (APPLICATION_NOT_PENDING) until it is resubmitted
--   V6  refusals: no platform.org_application.review (42501), a bad action
--       (22023), an unknown organization (P0002), and an applicant whose
--       account is gone (APPLICANT_GONE)
--   V7  a name with no Latin letters or digits gets the slug 'org'
--   B1  set_organization_bank_account needs bank_account.replace: the owner
--       may, an admin may not (42501)
--   B2  an unchanged save keeps the row and its verdict (changed false)
--   B3  a changed save inserts a pending row and masks the replaced one,
--       because its verification has a fee
--   B4  an unchanged save of a rejected account is a retry: a new row
--   B5  an unknown organization raises P0002
--
-- Masking a replaced account a payout points at needs payouts (#1118).
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.apply(p_user uuid, p_name text, p_entity org_entity_type, p_reg_no text)
RETURNS uuid
LANGUAGE sql
AS $$
  SELECT (create_organization_application(
    p_created_by          => p_user,
    p_name                => p_name,
    p_email               => 'org@test.local',
    p_entity_type         => p_entity,
    p_registered_name     => p_name || ' Registered',
    p_agreement_version   => current_organizer_agreement_version(),
    p_documents           => jsonb_build_array(jsonb_build_object(
      'storage_path', 'users/' || p_user || '/org-kyb/' || gen_random_uuid() || '.pdf',
      'original_filename', 'registration.pdf')),
    p_registration_number => p_reg_no
  )->>'id')::uuid;
$$;

CREATE FUNCTION pg_temp.read_as(p_user uuid, p_sql text)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO v_count;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN v_count;
END;
$$;

DO $$
DECLARE
  v_owner    uuid;
  v_admin    uuid;
  v_outsider uuid;
  v_reviewer uuid;
  v_applicant uuid;
  v_org      uuid;
  v_org2     uuid;
  v_result   jsonb;
  v_bank     uuid;
  v_count    integer;
  v_text     text;
  v_sql      text;
BEGIN
  v_owner := test.account('staff.owner@gmail.com', 'Ola', 'Owner');
  v_admin := test.account('staff.admin@gmail.com', 'Adi', 'Admin');
  v_outsider := test.account('staff.outsider@gmail.com', 'Oto', 'Outsider');
  v_reviewer := test.admin();

  -- ---- P1: permission helpers -----------------------------------------------------
  v_org := test.organization('Staff Club', false, v_owner);
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_admin, 'admin', v_org);
  IF NOT has_org_permission_for_user(v_owner, v_org, 'bank_account.read')
     OR has_org_permission_for_user(v_admin, v_org, 'bank_account.read')
     OR NOT has_org_permission_for_user(v_admin, v_org, 'pricing_plan.read')
     OR has_org_permission_for_user(v_outsider, v_org, 'pricing_plan.read') THEN
    RAISE EXCEPTION 'P1 FAIL: has_org_permission_for_user';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin)::text, true);
  IF NOT is_org_member(v_org) OR NOT has_org_permission(v_org, 'tournament.create')
     OR has_org_permission(v_org, 'org.update') THEN
    RAISE EXCEPTION 'P1 FAIL: is_org_member / has_org_permission for the admin';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider)::text, true);
  IF is_org_member(v_org) THEN RAISE EXCEPTION 'P1 FAIL: an outsider is a member'; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'P1 PASS — permissions follow the staff role';

  -- ---- P2: the read policies ----------------------------------------------------------
  INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder, account_number)
    VALUES (v_org, 'Maybank', 'MBBEMYKL', 'Staff Club', '514011112222');
  INSERT INTO organization_documents (organization_id, storage_path, original_filename, uploaded_by)
    VALUES (v_org, 'users/' || v_owner || '/org-kyb/ssm.pdf', 'ssm.pdf', v_owner);
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  FOREACH v_sql IN ARRAY ARRAY[
    format('SELECT count(*) FROM organizations WHERE id = %L', v_org),
    format('SELECT count(*) FROM organization_staff WHERE organization_id = %L', v_org),
    format('SELECT count(*) FROM organization_bank_accounts WHERE organization_id = %L', v_org),
    format('SELECT count(*) FROM organization_documents WHERE organization_id = %L', v_org),
    format('SELECT count(*) FROM organization_pricing_plans WHERE organization_id = %L', v_org),
    format('SELECT least(count(*), 1) FROM audit_logs WHERE organization_id = %L', v_org)
  ] LOOP
    IF pg_temp.read_as(v_owner, v_sql) = 0 THEN
      RAISE EXCEPTION 'P2 FAIL: the owner can''t read: %', v_sql;
    END IF;
    IF pg_temp.read_as(v_outsider, v_sql) <> 0 THEN
      RAISE EXCEPTION 'P2 FAIL: an outsider reads: %', v_sql;
    END IF;
    v_count := pg_temp.read_as(v_admin, v_sql);
    IF (v_sql LIKE '%organization_bank_accounts%' OR v_sql LIKE '%organization_documents%'
        OR v_sql LIKE '%audit_logs%') <> (v_count = 0) THEN
      RAISE EXCEPTION 'P2 FAIL: the admin reads % from: %', v_count, v_sql;
    END IF;
  END LOOP;
  -- Soft-deleted, the organization is hidden from its staff; the platform
  -- admin still sees it.
  UPDATE organizations SET deleted_at = now() WHERE id = v_org;
  v_sql := format('SELECT count(*) FROM organizations WHERE id = %L', v_org);
  IF pg_temp.read_as(v_owner, v_sql) <> 0 OR pg_temp.read_as(v_admin, v_sql) <> 0 THEN
    RAISE EXCEPTION 'P2 FAIL: staff read a soft-deleted organization';
  END IF;
  IF pg_temp.read_as(v_reviewer, v_sql) <> 1 THEN
    RAISE EXCEPTION 'P2 FAIL: the platform admin can''t read a soft-deleted organization';
  END IF;
  UPDATE organizations SET deleted_at = NULL WHERE id = v_org;
  RAISE NOTICE 'P2 PASS — staff read what their role allows';

  -- ---- V1 / V2: approve -------------------------------------------------------------------
  v_applicant := test.account('applicant.v1@gmail.com', 'Ana', 'Applicant');
  v_org := pg_temp.apply(v_applicant, 'Apply', 'sports_body', 'PJS-001');
  v_result := review_organization_application(v_org, v_reviewer, 'approve', NULL, true);
  IF v_result->>'slug' <> 'apply-2' OR v_result->>'pricing_plan' <> 'sports_body'
     OR (v_result->>'already_reviewed')::boolean THEN
    RAISE EXCEPTION 'V1 FAIL: %', v_result;
  END IF;
  PERFORM 1 FROM organizations WHERE id = v_org AND approved_at IS NOT NULL AND slug = 'apply-2';
  IF NOT FOUND THEN RAISE EXCEPTION 'V1 FAIL: organization not approved'; END IF;
  PERFORM 1 FROM organization_applications
    WHERE organization_id = v_org AND status = 'approved' AND reviewed_by = v_reviewer AND reviewed_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'V1 FAIL: application not approved'; END IF;
  IF NOT has_org_permission_for_user(v_applicant, v_org, 'org.ownership.transfer') THEN
    RAISE EXCEPTION 'V1 FAIL: the applicant isn''t owner';
  END IF;
  SELECT string_agg(plan::text, ',') INTO v_text FROM organization_pricing_plans WHERE organization_id = v_org;
  IF v_text <> 'sports_body' THEN RAISE EXCEPTION 'V1 FAIL: plans %', v_text; END IF;
  v_result := review_organization_application(v_org, v_reviewer, 'approve', NULL);
  IF NOT (v_result->>'already_reviewed')::boolean
     OR (SELECT count(*) FROM organization_pricing_plans WHERE organization_id = v_org) <> 1 THEN
    RAISE EXCEPTION 'V2 FAIL: %', v_result;
  END IF;
  RAISE NOTICE 'V1/V2 PASS — approval sets slug, owner and plan once';

  -- ---- V3: plans ------------------------------------------------------------------------------
  v_org := pg_temp.apply(v_applicant, 'Unverified Body', 'sports_body', 'PJS-002');
  v_result := review_organization_application(v_org, v_reviewer, 'approve', NULL, false);
  v_org2 := pg_temp.apply(v_applicant, 'Company Body', 'company', '202001234567');
  PERFORM review_organization_application(v_org2, v_reviewer, 'approve', NULL, true);
  IF v_result->>'pricing_plan' <> 'standard'
     OR (SELECT plan::text FROM organization_pricing_plans WHERE organization_id = v_org2) <> 'standard' THEN
    RAISE EXCEPTION 'V3 FAIL: %', v_result;
  END IF;
  RAISE NOTICE 'V3 PASS — only a verified sports body gets the sports_body plan';

  -- ---- V4: shared pending names ------------------------------------------------------------------
  v_org := pg_temp.apply(v_applicant, 'Shared Name Club', 'society', 'PPM-1');
  v_org2 := pg_temp.apply(v_owner, 'shared name club', 'society', 'PPM-2');
  PERFORM review_organization_application(v_org, v_reviewer, 'approve', NULL);
  BEGIN
    PERFORM review_organization_application(v_org2, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V4 FAIL: two organizations approved under one name';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NAME_TAKEN:%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'V4 PASS — the first approval takes a shared name';

  -- ---- V5: reject, then resubmit -------------------------------------------------------------------
  BEGIN
    PERFORM review_organization_application(v_org2, v_reviewer, 'reject', '  ');
    RAISE EXCEPTION 'V5 FAIL: a rejection without a note';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  v_result := review_organization_application(v_org2, v_reviewer, 'reject', 'Choose another name');
  PERFORM 1 FROM organization_applications
    WHERE organization_id = v_org2 AND status = 'rejected' AND review_note = 'Choose another name'
      AND reviewed_by = v_reviewer;
  IF NOT FOUND OR v_result->>'status' <> 'rejected' THEN RAISE EXCEPTION 'V5 FAIL: %', v_result; END IF;
  BEGIN
    PERFORM review_organization_application(v_org2, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V5 FAIL: a rejected application was approved';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'APPLICATION_NOT_PENDING:%' THEN RAISE; END IF;
  END;
  PERFORM resubmit_organization_application(v_org2, v_owner, 'Renamed Name Club', 'org@test.local',
    'society', 'Renamed Registered', current_organizer_agreement_version(),
    ARRAY(SELECT id FROM organization_documents WHERE organization_id = v_org2), '[]',
    p_registration_number => 'PPM-2');
  v_result := review_organization_application(v_org2, v_reviewer, 'approve', 'Name fixed');
  IF v_result->>'slug' <> 'renamed-name-club' THEN RAISE EXCEPTION 'V5 FAIL: %', v_result; END IF;
  RAISE NOTICE 'V5 PASS — a rejection needs a note and waits for the resubmission';

  -- ---- V6: refusals ------------------------------------------------------------------------------------
  v_org := pg_temp.apply(v_outsider, 'Refused Club', 'institution', NULL);
  BEGIN
    PERFORM review_organization_application(v_org, v_owner, 'approve', NULL);
    RAISE EXCEPTION 'V6 FAIL: an organizer reviewed an application';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM review_organization_application(v_org, v_reviewer, 'approved', NULL);
    RAISE EXCEPTION 'V6 FAIL: a bad action';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM review_organization_application(gen_random_uuid(), v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V6 FAIL: an unknown organization';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  -- Deleting the applicant's account withdraws the application (#1050).
  UPDATE users SET deleted_at = now() WHERE id = v_outsider;
  BEGIN
    PERFORM review_organization_application(v_org, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V6 FAIL: approved a withdrawn application';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  UPDATE organizations SET deleted_at = NULL WHERE id = v_org;
  BEGIN
    PERFORM review_organization_application(v_org, v_reviewer, 'approve', NULL);
    RAISE EXCEPTION 'V6 FAIL: approved with no applicant';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'APPLICANT_GONE:%' THEN RAISE; END IF;
  END;
  UPDATE users SET deleted_at = NULL WHERE id = v_outsider;
  RAISE NOTICE 'V6 PASS — reviews refuse non-admins, bad actions, unknown and orphaned applications';

  -- ---- V7: a slug from a non-Latin name ---------------------------------------------------------------
  v_org := pg_temp.apply(v_applicant, '象棋会', 'institution', NULL);
  v_result := review_organization_application(v_org, v_reviewer, 'approve', NULL);
  IF v_result->>'slug' !~ '^org(-[0-9]+)?$' THEN RAISE EXCEPTION 'V7 FAIL: %', v_result; END IF;
  RAISE NOTICE 'V7 PASS — a name with nothing to slug becomes org';

  -- ---- B1-B5: replacing a bank account -------------------------------------------------------------------
  v_org := test.organization('Bank Staff Club', true, v_owner);
  PERFORM test.grant(v_owner, 'owner', v_org);
  PERFORM test.grant(v_admin, 'admin', v_org);
  BEGIN
    PERFORM set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'Bank Staff Club', '514000000001', v_admin);
    RAISE EXCEPTION 'B1 FAIL: an admin replaced the bank account';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  v_result := set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'Bank Staff Club', '514000000001', v_owner);
  v_bank := (v_result->>'id')::uuid;
  IF NOT (v_result->>'changed')::boolean OR v_result->>'status' <> 'pending'
     OR v_result->>'account_number_last4' <> '0001' OR v_result ? 'account_number' THEN
    RAISE EXCEPTION 'B1 FAIL: %', v_result;
  END IF;
  PERFORM settle_bank_account_verification(v_bank, 11, true, NULL, 'BANK STAFF CLUB', true);
  v_result := set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'Bank Staff Club', '514000000001', v_owner);
  IF (v_result->>'changed')::boolean OR (v_result->>'id')::uuid <> v_bank OR v_result->>'status' <> 'verified' THEN
    RAISE EXCEPTION 'B2 FAIL: %', v_result;
  END IF;
  v_result := set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'Bank Staff Club', '514000000002', v_owner);
  IF NOT (v_result->>'changed')::boolean OR v_result->>'status' <> 'pending'
     OR (SELECT account_number FROM organization_bank_accounts WHERE id = v_bank) <> '****0001' THEN
    RAISE EXCEPTION 'B3 FAIL: %', v_result;
  END IF;
  v_bank := (v_result->>'id')::uuid;
  PERFORM settle_bank_account_verification(v_bank, 12, false, 'Account closed');
  v_result := set_organization_bank_account(v_org, 'MBBEMYKL', 'Maybank', 'Bank Staff Club', '514000000002', v_owner);
  IF NOT (v_result->>'changed')::boolean OR (v_result->>'id')::uuid = v_bank OR v_result->>'status' <> 'pending' THEN
    RAISE EXCEPTION 'B4 FAIL: %', v_result;
  END IF;
  SELECT count(*) INTO v_count FROM organization_bank_accounts WHERE organization_id = v_org;
  -- CHIP charged for verifying the two replaced ones (#1283), so they stay, masked.
  IF v_count <> 3 THEN RAISE EXCEPTION 'B3/B4 FAIL: % rows left', v_count; END IF;
  BEGIN
    PERFORM set_organization_bank_account(gen_random_uuid(), 'MBBEMYKL', 'Maybank', 'X', '514000000003', v_owner);
    RAISE EXCEPTION 'B5 FAIL: an unknown organization';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  RAISE NOTICE 'B1-B5 PASS — the owner replaces the account; replaced rows are masked';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
