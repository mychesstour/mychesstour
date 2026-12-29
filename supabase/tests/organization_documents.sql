-- =============================================================================
-- Regression test: organization_documents (#1098) and the application
-- transactions that write them, create_organization_application and
-- resubmit_organization_application (#518, #582, #374, #671).
--
-- Creating an application is ALL OR NOTHING: a partial failure that left the
-- organization row behind would hold its name, and the applicant could never
-- retry. Documents carry no type any more, so the entity rule is a
-- registration number where the entity has one, plus at least one document.
--
-- Covers:
--   C1  create writes the organization (public fields), application 1 (the
--       registered name, registration number, entity type and past
--       tournaments), the agreement acceptance and the documents together,
--       and no bank account (#671)
--   C2  a company with no registration number, or any application with no
--       document, raises ENTITY_DOCS_REQUIRED and rolls back wholly: the name
--       stays free
--   C3  an approved organization's name raises NAME_TAKEN, not a raw 23505;
--       pending applications can share a name (any case)
--   C4  an independent organizer's registration number is dropped; an
--       institution may leave it out
--   C5  a blank registered name raises REGISTERED_NAME_REQUIRED
--   C6  10 documents are accepted; 11 raise TOO_MANY_DOCUMENTS and leave no
--       organization, application or document behind (#1055)
--   R1  resubmitting a rejected application appends application 2 (pending),
--       keeps the chosen documents, drops the rest (returning their paths),
--       adds the new ones, updates the public fields, and records the
--       agreement only once per version
--   R2  resubmit refuses: another user's application, one that isn't
--       rejected, an approved organization's name, no documents left
--       (another organization's document ids don't count), more than 10, and
--       a blank registered name; a refusal changes nothing
--   A1  audit snapshots of a document redact the storage path and file name,
--       and carry the organization_id
--   S1  reads: the uploader and platform.org_application.read, no one else; clients
--       call neither function
--
-- Approving an application (review_organization_application) and the
-- organization staff's read policy are in organization_staff.sql (#1099).
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.docs(p_user uuid, p_names text[])
RETURNS jsonb
LANGUAGE sql
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'storage_path', 'users/' || p_user || '/org-kyb/' || gen_random_uuid() || '-' || n,
    'original_filename', n
  )), '[]'::jsonb)
  FROM unnest(p_names) n;
$$;

CREATE FUNCTION pg_temp.apply(
  p_user uuid, p_name text, p_entity org_entity_type, p_reg_no text,
  p_docs jsonb, p_registered text DEFAULT 'Persatuan Catur Ujian'
)
RETURNS jsonb
LANGUAGE sql
AS $$
  SELECT create_organization_application(
    p_created_by          => p_user,
    p_name                => p_name,
    p_email               => 'org@test.local',
    p_entity_type         => p_entity,
    p_registered_name     => p_registered,
    p_agreement_version   => current_organizer_agreement_version(),
    p_documents           => p_docs,
    p_past_tournament_refs => 'KL Open 2025',
    p_registration_number => p_reg_no
  );
$$;

CREATE FUNCTION pg_temp.reject(p_org uuid)
RETURNS void
LANGUAGE sql
AS $$
  UPDATE organization_applications
     SET status = 'rejected', reviewed_at = now(), review_note = 'Blurry registration'
   WHERE organization_id = p_org AND status = 'pending';
$$;

DO $$
DECLARE
  v_auth     uuid := gen_random_uuid();
  v_user     uuid;
  v_other    uuid;
  v_admin    uuid;
  v_org      uuid;
  v_org2     uuid;
  v_result   jsonb;
  v_docs     jsonb;
  v_keep     uuid;
  v_drop     text;
  v_count    integer;
  v_text     text;
  v_snapshot jsonb;
  v_audit_org uuid;
BEGIN
  v_user := test.account('applicant@gmail.com', 'Ali', 'Applicant', v_auth);
  v_other := test.account('other.applicant@gmail.com', 'Oni', 'Other');
  v_admin := test.admin();

  -- ---- C1: the application transaction ------------------------------------------
  v_docs := pg_temp.docs(v_user, ARRAY['ros.pdf', 'letter.pdf']);
  v_result := pg_temp.apply(v_user, 'Docs Chess Club', 'society', ' PPM-001-14 ', v_docs);
  v_org := (v_result->>'id')::uuid;
  IF v_result->>'status' <> 'pending' OR v_result->>'registration_number' <> 'PPM-001-14'
     OR (v_result->>'application_id') IS NULL THEN
    RAISE EXCEPTION 'C1 FAIL: result %', v_result;
  END IF;
  PERFORM 1 FROM organizations
    WHERE id = v_org AND name = 'Docs Chess Club' AND created_by = v_user
      AND approved_at IS NULL AND slug IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'C1 FAIL: organization row'; END IF;
  PERFORM 1 FROM organization_applications
    WHERE organization_id = v_org AND status = 'pending' AND entity_type = 'society'
      AND registered_name = 'Persatuan Catur Ujian' AND registration_number = 'PPM-001-14'
      AND past_tournament_refs = 'KL Open 2025' AND submitted_by = v_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'C1 FAIL: application row'; END IF;
  SELECT count(*) INTO v_count FROM organizer_agreement_acceptances
    WHERE organization_id = v_org AND accepted_by = v_user
      AND version = current_organizer_agreement_version();
  IF v_count <> 1 THEN RAISE EXCEPTION 'C1 FAIL: % agreement rows', v_count; END IF;
  SELECT count(*) INTO v_count FROM organization_documents
    WHERE organization_id = v_org AND uploaded_by = v_user
      AND original_filename IN ('ros.pdf', 'letter.pdf');
  IF v_count <> 2 THEN RAISE EXCEPTION 'C1 FAIL: % documents', v_count; END IF;
  SELECT count(*) INTO v_count FROM organization_bank_accounts WHERE organization_id = v_org;
  IF v_count <> 0 THEN RAISE EXCEPTION 'C1 FAIL: a bank account was created'; END IF;
  RAISE NOTICE 'C1 PASS — organization, application, agreement and documents in one transaction';

  -- ---- C2: the entity rule, and total rollback ----------------------------------
  BEGIN
    PERFORM pg_temp.apply(v_user, 'Rollback Chess Co', 'company', '  ', pg_temp.docs(v_user, ARRAY['a.pdf']));
    RAISE EXCEPTION 'C2 FAIL: a company with no registration number';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM pg_temp.apply(v_user, 'Rollback Chess Co', 'institution', NULL, '[]'::jsonb);
    RAISE EXCEPTION 'C2 FAIL: an application with no document';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED:%' THEN RAISE; END IF;
  END;
  SELECT count(*) INTO v_count FROM organizations WHERE name = 'Rollback Chess Co';
  IF v_count <> 0 THEN RAISE EXCEPTION 'C2 FAIL: a refused application left an organization'; END IF;
  RAISE NOTICE 'C2 PASS — the entity rule holds and a refusal leaves nothing';

  -- ---- C3: names ---------------------------------------------------------------------
  PERFORM test.organization('Taken Chess Club');
  BEGIN
    PERFORM pg_temp.apply(v_user, 'taken chess club', 'society', 'PPM-9', pg_temp.docs(v_user, ARRAY['a.pdf']));
    RAISE EXCEPTION 'C3 FAIL: an approved name was reused';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NAME_TAKEN:%' THEN RAISE; END IF;
  END;
  v_org2 := (pg_temp.apply(v_other, 'DOCS CHESS CLUB', 'society', 'PPM-2', pg_temp.docs(v_other, ARRAY['b.pdf']))->>'id')::uuid;
  IF v_org2 IS NULL OR v_org2 = v_org THEN RAISE EXCEPTION 'C3 FAIL: pending names not shared'; END IF;
  RAISE NOTICE 'C3 PASS — approved names are taken, pending ones shared';

  -- ---- C4 / C5: registration numbers and registered names ------------------------------
  v_result := pg_temp.apply(v_user, 'Solo Organizer', 'independent', 'PPM-999', pg_temp.docs(v_user, ARRAY['mykad.pdf']), 'Ali bin Applicant');
  SELECT registration_number INTO v_text FROM organization_applications
    WHERE organization_id = (v_result->>'id')::uuid;
  IF v_text IS NOT NULL OR (v_result->>'registration_number') IS NOT NULL THEN
    RAISE EXCEPTION 'C4 FAIL: an independent organizer kept %', v_text;
  END IF;
  v_result := pg_temp.apply(v_user, 'Uni Chess', 'institution', NULL, pg_temp.docs(v_user, ARRAY['letter.pdf']), 'Universiti Ujian');
  IF (v_result->>'registration_number') IS NOT NULL THEN
    RAISE EXCEPTION 'C4 FAIL: institution %', v_result;
  END IF;
  BEGIN
    PERFORM pg_temp.apply(v_user, 'Nameless Club', 'society', 'PPM-3', pg_temp.docs(v_user, ARRAY['a.pdf']), '   ');
    RAISE EXCEPTION 'C5 FAIL: a blank registered name';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'REGISTERED_NAME_REQUIRED:%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C4/C5 PASS — registration numbers follow the entity; the registered name is required';

  -- ---- R2 (part): nothing to resubmit while pending --------------------------------------
  BEGIN
    PERFORM resubmit_organization_application(v_org, v_user, 'Docs Chess Club', 'org@test.local',
      'society', 'Persatuan Catur Ujian', current_organizer_agreement_version(), '{}', pg_temp.docs(v_user, ARRAY['x.pdf']),
      p_registration_number => 'PPM-001-14');
    RAISE EXCEPTION 'R2 FAIL: a pending application was resubmitted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'APPLICATION_NOT_REJECTED:%' THEN RAISE; END IF;
  END;

  -- ---- C6: at most 10 documents ---------------------------------------------------
  v_result := pg_temp.apply(v_other, 'Ten Documents Chess Club', 'society', 'PPM-10',
    pg_temp.docs(v_other, ARRAY['1','2','3','4','5','6','7','8','9','10']));
  SELECT count(*) INTO v_count FROM organization_documents
    WHERE organization_id = (v_result->>'id')::uuid;
  IF v_count <> 10 THEN RAISE EXCEPTION 'C6 FAIL: % of 10 documents saved', v_count; END IF;
  SELECT jsonb_build_array((SELECT count(*) FROM organizations),
    (SELECT count(*) FROM organization_applications), (SELECT count(*) FROM organization_documents))
    INTO v_snapshot;
  BEGIN
    PERFORM pg_temp.apply(v_other, 'Eleven Documents Chess Club', 'society', 'PPM-11',
      pg_temp.docs(v_other, ARRAY['1','2','3','4','5','6','7','8','9','10','11']));
    RAISE EXCEPTION 'C6 FAIL: eleven documents';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'TOO_MANY_DOCUMENTS:%' THEN RAISE; END IF;
  END;
  IF v_snapshot <> jsonb_build_array((SELECT count(*) FROM organizations),
    (SELECT count(*) FROM organization_applications), (SELECT count(*) FROM organization_documents)) THEN
    RAISE EXCEPTION 'C6 FAIL: the refused application left something behind';
  END IF;
  RAISE NOTICE 'C6 PASS — ten documents are accepted, eleven leave nothing';

  -- ---- R1: reject, then amend and resubmit ------------------------------------------------
  PERFORM pg_temp.reject(v_org);
  SELECT id INTO v_keep FROM organization_documents WHERE organization_id = v_org AND original_filename = 'letter.pdf';
  SELECT storage_path INTO v_drop FROM organization_documents WHERE organization_id = v_org AND original_filename = 'ros.pdf';
  v_result := resubmit_organization_application(
    p_org_id               => v_org,
    p_user_id              => v_user,
    p_name                 => 'Docs Chess Club KL',
    p_email                => 'new@test.local',
    p_entity_type          => 'society',
    p_registered_name      => 'Persatuan Catur Ujian KL',
    p_agreement_version    => current_organizer_agreement_version(),
    p_keep_document_ids    => ARRAY[v_keep],
    p_new_documents        => pg_temp.docs(v_user, ARRAY['ros-clear.pdf']),
    p_registration_number  => 'PPM-001-14'
  );
  IF v_result->>'status' <> 'pending'
     OR v_result->'removed_storage_paths' <> jsonb_build_array(v_drop) THEN
    RAISE EXCEPTION 'R1 FAIL: result %', v_result;
  END IF;
  SELECT count(*) INTO v_count FROM organization_applications WHERE organization_id = v_org;
  IF v_count <> 2 THEN RAISE EXCEPTION 'R1 FAIL: % applications', v_count; END IF;
  PERFORM 1 FROM organization_applications
    WHERE organization_id = v_org AND status = 'rejected' AND registered_name = 'Persatuan Catur Ujian';
  IF NOT FOUND THEN RAISE EXCEPTION 'R1 FAIL: the rejected submission changed'; END IF;
  PERFORM 1 FROM organization_applications
    WHERE id = (v_result->>'application_id')::integer AND status = 'pending'
      AND registered_name = 'Persatuan Catur Ujian KL';
  IF NOT FOUND THEN RAISE EXCEPTION 'R1 FAIL: the new submission'; END IF;
  SELECT string_agg(original_filename, ',' ORDER BY original_filename) INTO v_text
    FROM organization_documents WHERE organization_id = v_org;
  IF v_text <> 'letter.pdf,ros-clear.pdf' THEN RAISE EXCEPTION 'R1 FAIL: documents %', v_text; END IF;
  PERFORM 1 FROM organizations WHERE id = v_org AND name = 'Docs Chess Club KL' AND email = 'new@test.local';
  IF NOT FOUND THEN RAISE EXCEPTION 'R1 FAIL: public fields not updated'; END IF;
  SELECT count(*) INTO v_count FROM organizer_agreement_acceptances WHERE organization_id = v_org;
  IF v_count <> 1 THEN RAISE EXCEPTION 'R1 FAIL: % agreement rows for one version', v_count; END IF;
  RAISE NOTICE 'R1 PASS — resubmitted as a new application; documents kept, dropped and added';

  -- ---- R2: what resubmit refuses -------------------------------------------------------------
  PERFORM pg_temp.reject(v_org);
  SELECT count(*) INTO v_count FROM organization_documents WHERE organization_id = v_org;
  BEGIN
    PERFORM resubmit_organization_application(v_org, v_other, 'Docs Chess Club KL', 'org@test.local',
      'society', 'X', current_organizer_agreement_version(), ARRAY[v_keep], '[]', p_registration_number => 'PPM-1');
    RAISE EXCEPTION 'R2 FAIL: another user resubmitted';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  BEGIN
    PERFORM resubmit_organization_application(v_org, v_user, 'Taken Chess Club', 'org@test.local',
      'society', 'X', current_organizer_agreement_version(), ARRAY[v_keep], '[]', p_registration_number => 'PPM-1');
    RAISE EXCEPTION 'R2 FAIL: an approved name';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NAME_TAKEN:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM resubmit_organization_application(v_org, v_user, 'Docs Chess Club KL', 'org@test.local',
      'society', 'X', current_organizer_agreement_version(),
      ARRAY(SELECT id FROM organization_documents WHERE organization_id = v_org2), '[]',
      p_registration_number => 'PPM-1');
    RAISE EXCEPTION 'R2 FAIL: another organization''s documents counted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'ENTITY_DOCS_REQUIRED:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM resubmit_organization_application(v_org, v_user, 'Docs Chess Club KL', 'org@test.local',
      'society', 'X', current_organizer_agreement_version(), ARRAY[v_keep],
      pg_temp.docs(v_user, ARRAY['1','2','3','4','5','6','7','8','9','10']), p_registration_number => 'PPM-1');
    RAISE EXCEPTION 'R2 FAIL: eleven documents';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'TOO_MANY_DOCUMENTS:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM resubmit_organization_application(v_org, v_user, 'Docs Chess Club KL', 'org@test.local',
      'society', ' ', current_organizer_agreement_version(), ARRAY[v_keep], '[]', p_registration_number => 'PPM-1');
    RAISE EXCEPTION 'R2 FAIL: a blank registered name';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'REGISTERED_NAME_REQUIRED:%' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM organization_documents WHERE organization_id = v_org) <> v_count
     OR (SELECT count(*) FROM organization_applications WHERE organization_id = v_org) <> 2 THEN
    RAISE EXCEPTION 'R2 FAIL: a refusal changed something';
  END IF;
  RAISE NOTICE 'R2 PASS — resubmit refuses other users, pending, taken names and bad document sets';

  -- ---- A1: audit snapshots ----------------------------------------------------------------------
  SELECT new_data, organization_id INTO v_snapshot, v_audit_org
    FROM audit_logs
    WHERE table_name = 'organization_documents' AND record_id = v_keep::text
    ORDER BY id DESC LIMIT 1;
  IF v_snapshot IS NULL THEN RAISE EXCEPTION 'A1 FAIL: no audit row'; END IF;
  IF v_snapshot->>'storage_path' LIKE 'users/%' OR v_snapshot->>'original_filename' = 'letter.pdf' THEN
    RAISE EXCEPTION 'A1 FAIL: snapshot kept %', v_snapshot;
  END IF;
  IF v_audit_org IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'A1 FAIL: audit organization %', v_audit_org;
  END IF;
  RAISE NOTICE 'A1 PASS — document snapshots redacted and organization-scoped';

  -- ---- S1: reads and grants ---------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_documents WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 2 THEN RAISE EXCEPTION 'S1 FAIL: the applicant reads % of their 2 document rows', v_count; END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', test.account('doc.outsider@gmail.com', 'Dot', 'Outsider'), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_documents;
  RESET ROLE;
  IF v_count <> 0 THEN RAISE EXCEPTION 'S1 FAIL: an outsider reads % document rows', v_count; END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM pg_temp.apply(v_user, 'Client Club', 'institution', NULL, pg_temp.docs(v_user, ARRAY['a.pdf']), 'Client');
    RAISE EXCEPTION 'S1 FAIL: a client created an application';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_documents WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 2 THEN RAISE EXCEPTION 'S1 FAIL: the admin reads % document rows', v_count; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — the uploader and admins read documents; clients call neither function';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
