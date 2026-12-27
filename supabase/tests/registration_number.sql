-- =============================================================================
-- Regression test: one approved organization per registration number (#1174).
--
-- Covers:
--   N1  the compared form: upper case, no spaces or dashes; nothing left is NULL
--   N2  a second organization with the same number and entity type is refused at
--       approval, however the number is written, naming the first; rejecting works
--   N3  the same number under another entity type is approved
--   N4  a number is free again once the organization that had it is deleted
--   N5  institutions and independent organizers with no number are approved
--   N6  the matches an admin is shown: approved and pending, not rejected,
--       deleted or itself; clients can't call it
--
-- Two approvals at once are in registration_number_race.sql.
--
-- HOW TO RUN: as the other suites. Runs inside a transaction that ROLLBACKs. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED".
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

DO $$
DECLARE
  v_admin   uuid := test.admin();
  v_user    uuid := test.account('number.one@gmail.com', 'Nur', 'One');
  v_other   uuid := test.account('number.two@gmail.com', 'Omar', 'Two');
  v_first   uuid;
  v_org     uuid;
  v_pending uuid;
  v_type    org_entity_type;
  v_number  text;
  v_detail  text;
  v_text    text;
BEGIN
  -- ---- N1: the compared form ---------------------------------------------------
  IF normalize_registration_number(' ppm-001 14–A ') <> 'PPM00114A'
     OR normalize_registration_number(' - ') IS NOT NULL
     OR normalize_registration_number(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'N1 FAIL: %', normalize_registration_number(' ppm-001 14–A ');
  END IF;
  RAISE NOTICE 'N1 PASS — compared in upper case without spaces or dashes';

  -- ---- N2: taken -----------------------------------------------------------------
  v_first := pg_temp.apply(v_user, 'First Club', 'society', 'PPM-001-14');
  PERFORM review_organization_application(v_first, v_admin, 'approve', NULL);
  FOREACH v_number IN ARRAY ARRAY['PPM-001-14', 'ppm 001 14', 'PPM00114'] LOOP
    v_org := pg_temp.apply(v_other, 'Second Club ' || v_number, 'society', v_number);
    BEGIN
      PERFORM review_organization_application(v_org, v_admin, 'approve', NULL);
      RAISE EXCEPTION 'N2 FAIL: approved a second organization with %', v_number;
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      IF SQLERRM NOT LIKE 'REGISTRATION_NUMBER_TAKEN:%' THEN RAISE; END IF;
    END;
    IF v_detail <> 'First Club' THEN RAISE EXCEPTION 'N2 FAIL: names %', v_detail; END IF;
  END LOOP;
  IF review_organization_application(v_org, v_admin, 'reject', 'Already registered')->>'status' <> 'rejected' THEN
    RAISE EXCEPTION 'N2 FAIL: not rejected';
  END IF;
  RAISE NOTICE 'N2 PASS — a taken number is refused at approval and can be rejected';

  -- ---- N3: another entity type -----------------------------------------------------
  v_org := pg_temp.apply(v_other, 'Sports Body', 'sports_body', 'PPM-001-14');
  PERFORM review_organization_application(v_org, v_admin, 'approve', NULL);
  RAISE NOTICE 'N3 PASS — another entity type is another registration';

  -- ---- N6: the matches ---------------------------------------------------------------
  SELECT string_agg(name || ':' || status, ', ' ORDER BY name) INTO v_text
    FROM organizations_sharing_registration_number(v_first);
  IF v_text IS DISTINCT FROM 'Second Club PPM-001-14:pending, Second Club ppm 001 14:pending'
     AND v_text IS DISTINCT FROM 'Second Club ppm 001 14:pending, Second Club PPM-001-14:pending' THEN
    RAISE EXCEPTION 'N6 FAIL: the approved organization matches %', v_text;
  END IF;
  SELECT organization_id INTO v_pending FROM organization_applications
    WHERE registration_number = 'ppm 001 14';
  SELECT name || ':' || status INTO v_text
    FROM organizations_sharing_registration_number(v_pending) LIMIT 1;
  IF v_text <> 'First Club:approved' THEN RAISE EXCEPTION 'N6 FAIL: the first match is %', v_text; END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM * FROM organizations_sharing_registration_number(v_first);
    RAISE EXCEPTION 'N6 FAIL: a client read the matches';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'N6 PASS — admins see approved and pending matches, the approved one first';

  -- ---- N4: freed by a deletion --------------------------------------------------------
  UPDATE organizations SET deleted_at = now() WHERE id = v_first;
  PERFORM review_organization_application(v_pending, v_admin, 'approve', NULL);
  RAISE NOTICE 'N4 PASS — a deleted organization frees its number';

  -- ---- N5: no number ---------------------------------------------------------------------
  FOREACH v_type IN ARRAY ARRAY['institution', 'independent']::org_entity_type[] LOOP
    FOR i IN 1..2 LOOP
      v_org := pg_temp.apply(v_user, 'No Number ' || v_type || i, v_type, NULL);
      PERFORM review_organization_application(v_org, v_admin, 'approve', NULL);
      IF EXISTS (SELECT 1 FROM organizations_sharing_registration_number(v_org)) THEN
        RAISE EXCEPTION 'N5 FAIL: a % with no number has a match', v_type;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'N5 PASS — no number, nothing to compare';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
