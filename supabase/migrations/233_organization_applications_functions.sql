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
