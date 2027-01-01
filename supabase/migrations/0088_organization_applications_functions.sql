-- =============================================================================
-- organization_applications: functions (#1095)
-- create_organization_application and resubmit_organization_application come
-- with organization_documents (#1098), review_organization_application with
-- organization_staff (#1099).
-- =============================================================================

-- Append-only rule for organization_applications: no DELETE, and an UPDATE
-- only while the row is pending, and only of the review columns (status,
-- reviewed_by, reviewed_at, review_note). A change made by a foreign key
-- action (pg_trigger_depth() > 1) is let through: the organization's delete
-- cascading to its applications, and a deleted account's id set NULL in
-- submitted_by / reviewed_by.
CREATE FUNCTION guard_organization_application_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APPLICATION_IMMUTABLE: organization applications are never deleted'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status <> 'pending'
     OR (to_jsonb(NEW) - ARRAY['status', 'reviewed_by', 'reviewed_at', 'review_note'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'reviewed_by', 'reviewed_at', 'review_note']) THEN
    RAISE EXCEPTION 'APPLICATION_IMMUTABLE: only a pending application''s review can change'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_organization_application_review() FROM PUBLIC, anon, authenticated;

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
--
-- A number belongs to at most one approved organization of an entity type that
-- isn't deleted (#1174). The number is on organization_applications and
-- deleted_at on organizations, so no partial unique index can say this:
-- review_organization_application locks the number and checks. Pending
-- applications may share one; whichever is approved first gets it.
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
