-- =============================================================================
-- 507 — One approved organization per registration number (#1174)
--
-- Every application creates its own organizations row, so one real
-- organization could be approved twice under two names. A registration number
-- now belongs to at most one approved organization of the same entity type that
-- isn't deleted. Pending applications may share one: whichever is approved
-- first gets it.
--
-- The number is on organization_applications and deleted_at is on
-- organizations, so no partial unique index can say this. The review takes a
-- lock on the number instead, so of two approvals at the same moment the
-- second waits and then sees the first.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- The form a number is compared in: upper case, without spaces or dashes.
-- What the applicant typed is kept for display. NULL when nothing is left.
CREATE FUNCTION normalize_registration_number(p_number text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT NULLIF(upper(regexp_replace(p_number, '[[:space:]–—-]', '', 'g')), '');
$$;

REVOKE EXECUTE ON FUNCTION normalize_registration_number(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION normalize_registration_number(text) TO service_role;

-- The other organizations, approved or with a pending application, whose
-- number and entity type match this organization's latest application. For
-- admins only: it tells one organization's number from another's.
CREATE FUNCTION organizations_sharing_registration_number(p_org_id uuid)
RETURNS TABLE (id uuid, name text, status approval_status)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.name::text, other.status
  FROM (
    SELECT a.entity_type, normalize_registration_number(a.registration_number) AS number
    FROM organization_applications a
    WHERE a.organization_id = p_org_id
    ORDER BY a.submitted_at DESC, a.id DESC
    LIMIT 1
  ) mine
  JOIN organization_applications other
    ON other.entity_type = mine.entity_type
   AND normalize_registration_number(other.registration_number) = mine.number
   AND other.status IN ('pending', 'approved')
   AND other.organization_id <> p_org_id
  JOIN organizations o ON o.id = other.organization_id AND o.deleted_at IS NULL
  ORDER BY other.status = 'approved' DESC, o.name, o.id;
$$;

REVOKE EXECUTE ON FUNCTION organizations_sharing_registration_number(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION organizations_sharing_registration_number(uuid) TO service_role;

-- As in 273, and an approval also refuses with REGISTRATION_NUMBER_TAKEN
-- (P0001), whose DETAIL is the name of the organization that has the number.
CREATE OR REPLACE FUNCTION review_organization_application(
  p_org_id               uuid,
  p_reviewer_id          uuid,
  p_action               text,
  p_review_note          text,
  p_sports_body_verified boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org           organizations;
  v_app           organization_applications;
  v_note          text := NULLIF(btrim(p_review_note), '');
  v_now           timestamptz := now();
  v_owner_role_id smallint;
  v_applicant     uuid;
  v_base          text;
  v_slug          text;
  v_n             integer := 1;
  v_plan          pricing_plan;
  v_constraint    text;
  v_number        text;
  v_taken_by      text;
BEGIN
  PERFORM assert_global_permission(p_reviewer_id, 'platform.org_application.review');
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'a rejection note is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_org
    FROM organizations
    WHERE id = p_org_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization % not found', p_org_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_app
    FROM organization_applications
    WHERE organization_id = p_org_id
    ORDER BY submitted_at DESC, id DESC
    LIMIT 1
    FOR UPDATE;

  IF p_action = 'approve' AND v_org.approved_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'id', v_org.id,
      'name', v_org.name,
      'slug', v_org.slug,
      'status', 'approved',
      'application_id', v_app.id,
      'already_reviewed', true
    );
  END IF;

  IF v_app.id IS NULL OR v_app.status <> 'pending' THEN
    RAISE EXCEPTION 'APPLICATION_NOT_PENDING: only a pending application can be reviewed'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'reject' THEN
    UPDATE organization_applications
      SET status = 'rejected', reviewed_by = p_reviewer_id, reviewed_at = v_now, review_note = v_note
      WHERE id = v_app.id;

    RETURN jsonb_build_object(
      'id', v_org.id,
      'name', v_org.name,
      'status', 'rejected',
      'application_id', v_app.id,
      'already_reviewed', false
    );
  END IF;

  v_applicant := COALESCE(v_app.submitted_by, v_org.created_by);
  IF v_applicant IS NULL
     OR NOT EXISTS (SELECT 1 FROM users WHERE id = v_applicant AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'APPLICANT_GONE: the applicant''s account no longer exists'
      USING ERRCODE = 'P0001';
  END IF;

  v_number := normalize_registration_number(v_app.registration_number);
  IF v_number IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('organization_registration_number:' || v_app.entity_type || ':' || v_number, 0));
    SELECT s.name INTO v_taken_by
      FROM organizations_sharing_registration_number(p_org_id) s
      WHERE s.status = 'approved'
      LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'REGISTRATION_NUMBER_TAKEN: an approved organization already has this registration number'
        USING ERRCODE = 'P0001', DETAIL = v_taken_by;
    END IF;
  END IF;

  v_base := COALESCE(
    NULLIF(btrim(regexp_replace(lower(v_org.name), '[^a-z0-9]+', '-', 'g'), '-'), ''),
    'org'
  );
  v_base := left(v_base, 240);
  v_slug := v_base;
  WHILE v_slug = 'apply' OR EXISTS (SELECT 1 FROM organizations WHERE slug = v_slug) LOOP
    v_n := v_n + 1;
    v_slug := v_base || '-' || v_n;
  END LOOP;

  BEGIN
    UPDATE organizations
      SET approved_at = v_now, slug = v_slug
      WHERE id = p_org_id;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'uq_organizations_name_active' THEN
        RAISE EXCEPTION 'NAME_TAKEN: an approved organization already uses this name'
          USING ERRCODE = 'P0001';
      END IF;
      RAISE;
  END;

  UPDATE organization_applications
    SET status = 'approved', reviewed_by = p_reviewer_id, reviewed_at = v_now, review_note = v_note
    WHERE id = v_app.id;

  SELECT id INTO v_owner_role_id
    FROM roles
    WHERE name = 'owner' AND scope = 'organization';
  IF v_owner_role_id IS NULL THEN
    RAISE EXCEPTION 'owner role not found';
  END IF;

  INSERT INTO organization_staff (organization_id, user_id, role_id)
    VALUES (p_org_id, v_applicant, v_owner_role_id)
    ON CONFLICT (organization_id, user_id) DO NOTHING;

  v_plan := CASE
    WHEN v_app.entity_type = 'sports_body' AND COALESCE(p_sports_body_verified, false) THEN 'sports_body'
    ELSE 'standard'
  END::pricing_plan;

  INSERT INTO organization_pricing_plans (organization_id, plan, created_at)
    VALUES (p_org_id, v_plan, v_now);

  RETURN jsonb_build_object(
    'id', v_org.id,
    'name', v_org.name,
    'slug', v_slug,
    'status', 'approved',
    'application_id', v_app.id,
    'pricing_plan', v_plan,
    'already_reviewed', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION review_organization_application(uuid, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION review_organization_application(uuid, uuid, text, text, boolean) TO service_role;
