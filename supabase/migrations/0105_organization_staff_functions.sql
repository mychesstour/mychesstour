-- =============================================================================
-- organization_staff: functions (#1099)
-- =============================================================================

-- Whether a given user holds a permission in an organization. Server-only.
CREATE FUNCTION has_org_permission_for_user(p_user_id uuid, p_org_id uuid, p_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM organization_staff s
    JOIN role_permissions rp ON rp.role_id = s.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE s.user_id = p_user_id
      AND s.organization_id = p_org_id
      AND p.key = p_permission
  );
$$;

REVOKE EXECUTE ON FUNCTION has_org_permission_for_user(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION has_org_permission_for_user(uuid, uuid, text) TO service_role;

-- Whether the caller holds a permission in an organization; used in
-- policies.
CREATE FUNCTION has_org_permission(p_org_id uuid, p_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT has_org_permission_for_user((SELECT auth.uid()), p_org_id, p_permission);
$$;

REVOKE EXECUTE ON FUNCTION has_org_permission(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_org_permission(uuid, text) TO anon, authenticated, service_role;

-- Raises '<p_code>: <permission> is required' (42501) unless the acting user
-- holds the permission in the organization. For the server-only functions
-- that take the acting user.
CREATE FUNCTION assert_org_permission(
  p_user_id    uuid,
  p_org_id     uuid,
  p_permission text,
  p_code       text DEFAULT 'FORBIDDEN'
)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR p_org_id IS NULL
     OR NOT has_org_permission_for_user(p_user_id, p_org_id, p_permission) THEN
    RAISE EXCEPTION '%: % is required', p_code, p_permission USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_org_permission(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_org_permission(uuid, uuid, text, text) TO service_role;

-- Whether the caller is staff of an organization, in any role. SECURITY
-- DEFINER so the organization_staff policy can use it without recursing.
CREATE FUNCTION is_org_member(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM organization_staff
    WHERE user_id = (SELECT auth.uid()) AND organization_id = p_org_id
  );
$$;

REVOKE EXECUTE ON FUNCTION is_org_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION is_org_member(uuid) TO anon, authenticated, service_role;

-- One owner per organization (#960). An organization with staff has exactly
-- one owner. The deferred trg_organization_staff_single_owner checks each
-- organization a statement touched, at commit, so a transfer can swap two
-- roles inside one transaction. It refuses (P0001):
--   ORG_OWNER_REQUIRED  the last owner is removed or demoted while staff
--                       remain
--   ORG_SINGLE_OWNER    a second owner is added
-- An organization with no staff (an application not yet approved) has no
-- owner to check, and neither has an organization row that is gone. Deleting
-- an owner's account cascades to their staff row, so it is refused while
-- other staff remain, until ownership has moved (#959).
CREATE FUNCTION assert_organization_single_owner(p_org_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff  integer;
  v_owners integer;
BEGIN
  PERFORM 1 FROM organizations WHERE id = p_org_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT count(*), count(*) FILTER (WHERE r.name = 'owner')
    INTO v_staff, v_owners
    FROM organization_staff s
    JOIN roles r ON r.id = s.role_id
   WHERE s.organization_id = p_org_id;

  IF v_staff > 0 AND v_owners = 0 THEN
    RAISE EXCEPTION 'ORG_OWNER_REQUIRED: organization % would be left without an owner', p_org_id
      USING ERRCODE = 'P0001';
  END IF;
  IF v_owners > 1 THEN
    RAISE EXCEPTION 'ORG_SINGLE_OWNER: organization % would have % owners', p_org_id, v_owners
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_organization_single_owner(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION check_organization_single_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM assert_organization_single_owner(OLD.organization_id);
  END IF;
  IF TG_OP = 'INSERT'
     OR (TG_OP = 'UPDATE' AND NEW.organization_id IS DISTINCT FROM OLD.organization_id) THEN
    PERFORM assert_organization_single_owner(NEW.organization_id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_organization_single_owner() FROM PUBLIC, anon, authenticated;

-- A platform admin approves or rejects an organization's pending
-- application, in one transaction with everything the decision implies:
--   approve  the application row is approved; the organization gets
--            approved_at and its slug; the applicant becomes its owner; and
--            the first organization_pricing_plans row is written: sports_body
--            only when the application's entity_type is sports_body AND the
--            reviewer verified it is a national or state sports body
--            (p_sports_body_verified), otherwise standard.
--   reject   the application row is rejected with p_review_note (required);
--            the applicant may resubmit (resubmit_organization_application).
-- Approving an approved organization again is a no-op
-- ({"already_reviewed": true}). Refuses with:
--   42501                   the reviewer lacks platform.org_application.review
--   22023                   a bad action, or a reject without a note
--   P0002                   no such organization
--   APPLICATION_NOT_PENDING (P0001) the latest submission isn't pending
--   APPLICANT_GONE          (P0001) the applicant's account no longer exists
--   NAME_TAKEN              (P0001) another organization with this name was
--                           approved first
--   REGISTRATION_NUMBER_TAKEN (P0001) an approved organization of the same
--                           entity type has this registration number; DETAIL
--                           is its name (#1174). The number is locked first,
--                           so of two approvals at once the second waits and
--                           then sees the first.
-- The slug comes from the name: lower-case letters and digits joined by
-- single hyphens, 'org' when nothing is left, and a numeric suffix when it is
-- taken or would be 'apply'.
CREATE FUNCTION review_organization_application(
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

-- Any member is told whether payouts can land; where they land needs
-- bank_account.read. No row when there is no active account, or the caller
-- isn't a member.
CREATE FUNCTION organization_bank_account_status(p_org_id uuid)
RETURNS TABLE (status bank_account_status, rejection_reason text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.status, b.rejection_reason
  FROM organization_bank_accounts b
  WHERE b.organization_id = p_org_id
    AND b.is_active
    AND is_org_member(p_org_id);
$$;

REVOKE EXECUTE ON FUNCTION organization_bank_account_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION organization_bank_account_status(uuid) TO authenticated, service_role;
