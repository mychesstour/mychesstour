-- =============================================================================
-- Retention of business verification documents (#669).
--
-- The Privacy Policy keeps SSM/ROS registrations and their supporting evidence
-- for up to 1 year after the organiser partnership ends. Nothing recorded when
-- a partnership ends, and nothing ever removed the documents.
--
--   organizations.partnership_ended_at  when the 1-year clock starts. Kept in
--     step by track_organization_partnership_end (BEFORE UPDATE):
--       * an application is rejected: the rejection time (reviewed_at). A
--         rejected organization never became a partner, so its evidence goes
--         a year after it was turned down;
--       * a rejected application is resubmitted (back to 'pending'): cleared,
--         since the documents are under review again;
--       * the organization is soft-deleted (deleted_at): the deletion time,
--         unless the clock already runs.
--     end_organization_partnership(org, at) records the end of an approved
--     organization's partnership: terminated by MY Chess Tour, at the
--     organizer's request, or on breach under Organizer Agreement clause 11.
--     There is no termination feature yet, so operations call it (see
--     docs/wiki/organization-offboarding.md); the feature should call it too.
--     Existing rejected organizations start their clock at their rejection.
--
--   organization_document_holds  one row per organization whose documents
--     must outlive the clock: an outstanding claw-back, a dispute, a legal
--     hold. Private (RLS on, no policies); operations add and remove rows.
--
--   organization_documents_due_for_purge(p_limit, p_now)  the work list of
--     the daily purge (POST /api/v1/cron/organization-documents): every
--     document of up to p_limit organizations whose partnership ended at
--     least 51 weeks ago, with no hold and no payout still in flight (one not
--     settled and not rejected). 51 weeks rather than 52 leaves a week for a
--     missed run, so the documents are gone within the year the policy
--     allows. The route removes the files through the Storage API, which
--     SQL can't do, then deletes the rows. Their audit rows already redact
--     the storage path and file name.
--
--   organization_documents.organization_id  ON DELETE RESTRICT instead of
--     CASCADE. Deleting an organization dropped the rows and orphaned the
--     files, which nothing could then find. An organization is soft-deleted;
--     a hard delete now has to purge its documents first.
-- =============================================================================

ALTER TABLE organizations ADD COLUMN partnership_ended_at timestamptz;

COMMENT ON COLUMN organizations.partnership_ended_at IS
  'When the organiser partnership ended, starting the 1-year retention clock for business verification documents (#669): rejection, soft deletion, or end_organization_partnership. Cleared when a rejected application is resubmitted.';

UPDATE organizations
  SET partnership_ended_at = COALESCE(reviewed_at, updated_at)
  WHERE approval_status = 'rejected' AND partnership_ended_at IS NULL;

CREATE OR REPLACE FUNCTION track_organization_partnership_end()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.approval_status = 'rejected' AND OLD.approval_status IS DISTINCT FROM 'rejected' THEN
    NEW.partnership_ended_at := COALESCE(NEW.reviewed_at, now());
  ELSIF OLD.approval_status = 'rejected' AND NEW.approval_status <> 'rejected' THEN
    NEW.partnership_ended_at := NULL;
  END IF;

  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    NEW.partnership_ended_at := COALESCE(NEW.partnership_ended_at, NEW.deleted_at);
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER track_partnership_end
  BEFORE UPDATE OF approval_status, deleted_at ON organizations
  FOR EACH ROW EXECUTE FUNCTION track_organization_partnership_end();

CREATE OR REPLACE FUNCTION end_organization_partnership(
  p_org_id   uuid,
  p_ended_at timestamptz DEFAULT now()
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org organizations;
BEGIN
  SELECT * INTO v_org FROM organizations WHERE id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization % not found', p_org_id USING ERRCODE = 'P0002';
  END IF;
  IF v_org.partnership_ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'ORG_PARTNERSHIP_ALREADY_ENDED: %', v_org.partnership_ended_at USING ERRCODE = 'P0001';
  END IF;
  IF v_org.approval_status <> 'approved' THEN
    RAISE EXCEPTION 'ORG_PARTNERSHIP_NOT_ACTIVE: %', v_org.approval_status USING ERRCODE = 'P0001';
  END IF;
  IF p_ended_at IS NULL OR p_ended_at > now() THEN
    RAISE EXCEPTION 'the end of a partnership can''t be in the future' USING ERRCODE = '22023';
  END IF;

  UPDATE organizations SET partnership_ended_at = p_ended_at WHERE id = p_org_id;
  RETURN p_ended_at;
END;
$$;

CREATE TABLE organization_document_holds (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  reason          text NOT NULL,
  held_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  held_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_document_hold_reason CHECK (btrim(reason) <> '')
);

COMMENT ON TABLE organization_document_holds IS
  'Organizations whose business verification documents are kept past the 1-year retention clock (#669): an outstanding claw-back, a dispute, a legal hold. Service role only.';

ALTER TABLE organization_document_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON organization_document_holds FROM anon, authenticated;

ALTER TABLE organization_documents
  DROP CONSTRAINT organization_documents_organization_id_fkey,
  ADD CONSTRAINT organization_documents_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION organization_documents_due_for_purge(
  p_limit integer DEFAULT 20,
  p_now   timestamptz DEFAULT now()
)
RETURNS TABLE (
  organization_id uuid,
  document_id     uuid,
  storage_path    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT o.id
      FROM organizations o
      WHERE o.partnership_ended_at <= p_now - interval '51 weeks'
        AND EXISTS (SELECT 1 FROM organization_documents d WHERE d.organization_id = o.id)
        AND NOT EXISTS (SELECT 1 FROM organization_document_holds h WHERE h.organization_id = o.id)
        AND NOT EXISTS (
          SELECT 1 FROM payouts p
          WHERE (p.organization_id = o.id OR p.recipient_organization_id = o.id)
            AND p.processed_at IS NULL
            AND p.approval <> 'rejected'
        )
      ORDER BY o.partnership_ended_at, o.id
      LIMIT GREATEST(p_limit, 0)
  )
  SELECT d.organization_id, d.id, d.storage_path
    FROM organization_documents d
    JOIN due ON due.id = d.organization_id
    ORDER BY d.organization_id, d.id;
$$;

REVOKE EXECUTE ON FUNCTION track_organization_partnership_end   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION end_organization_partnership         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION organization_documents_due_for_purge FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION end_organization_partnership         TO service_role;
GRANT EXECUTE ON FUNCTION organization_documents_due_for_purge TO service_role;
