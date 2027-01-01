-- =============================================================================
-- organization_documents: functions (#1098)
-- create_organization_application and resubmit_organization_application are
-- here rather than with organization_applications (#1095): they write
-- documents too.
-- =============================================================================

-- Normalises the registration number and checks an application's documents
-- fit its entity type, raising ENTITY_DOCS_REQUIRED otherwise:
--   sports_body, company, society  need a registration number (SSM or ROS);
--   institution                    may give one;
--   independent                    has none: normalised to NULL, so the
--                                  column means one thing.
-- Every application needs at least one document. Documents carry no type any
-- more, so which document is which is the reviewer's call.
CREATE FUNCTION assert_org_entity_documents(
  p_entity_type         org_entity_type,
  p_registration_number varchar(100),
  p_document_count      integer
)
RETURNS varchar(100)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reg_no varchar(100) := NULLIF(btrim(p_registration_number), '');
BEGIN
  IF p_entity_type IS NULL THEN
    RAISE EXCEPTION 'ENTITY_DOCS_REQUIRED: an entity type is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_entity_type = 'independent' THEN
    v_reg_no := NULL;
  ELSIF p_entity_type <> 'institution' AND v_reg_no IS NULL THEN
    RAISE EXCEPTION 'ENTITY_DOCS_REQUIRED: a % must supply its registration number', p_entity_type
      USING ERRCODE = 'P0001';
  END IF;

  IF COALESCE(p_document_count, 0) < 1 THEN
    RAISE EXCEPTION 'ENTITY_DOCS_REQUIRED: at least one verification document is required'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_reg_no;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_org_entity_documents(org_entity_type, varchar, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_org_entity_documents(org_entity_type, varchar, integer) TO service_role;

-- Creates the organization, its first application, its documents and its
-- Organizer Agreement acceptance in one transaction (#582). All or nothing:
-- a failure partway through would otherwise leave the organization created
-- and the applicant unable to retry. The entity rule and the limit of 10
-- documents (TOO_MANY_DOCUMENTS, #1055) are enforced here, not only in the
-- route, so calling the RPC directly can't skip them. No bank account (#671):
-- an approved organization adds its payout account in its settings.
-- p_documents is a JSON array of {storage_path, original_filename}.
-- p_agreement_version comes from legal.ts. Failures raise with a stable
-- prefix the route maps to HTTP codes.
CREATE FUNCTION create_organization_application(
  p_created_by           uuid,
  p_name                 varchar(255),
  p_email                varchar(255),
  p_entity_type          org_entity_type,
  p_registered_name      varchar(255),
  p_agreement_version    varchar(20),
  p_documents            jsonb,
  p_description          text DEFAULT NULL,
  p_links                jsonb DEFAULT NULL,
  p_phone                varchar(16) DEFAULT NULL,
  p_past_tournament_refs text DEFAULT NULL,
  p_registration_number  varchar(100) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id         uuid;
  v_application_id integer;
  v_docs           jsonb := COALESCE(p_documents, '[]'::jsonb);
  v_reg_no         varchar(100);
  v_registered     varchar(255) := NULLIF(btrim(p_registered_name), '');
BEGIN
  IF v_registered IS NULL THEN
    RAISE EXCEPTION 'REGISTERED_NAME_REQUIRED: the legal registered name is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF jsonb_array_length(v_docs) > 10 THEN
    RAISE EXCEPTION 'TOO_MANY_DOCUMENTS: at most 10 documents can be submitted'
      USING ERRCODE = 'P0001';
  END IF;

  v_reg_no := assert_org_entity_documents(
    p_entity_type, p_registration_number, jsonb_array_length(v_docs)
  );

  PERFORM assert_org_name_available(p_name);

  INSERT INTO organizations (name, description, links, email, phone, created_by)
  VALUES (p_name, p_description, p_links, p_email, p_phone, p_created_by)
  RETURNING id INTO v_org_id;

  INSERT INTO organization_applications (
    organization_id, registered_name, registration_number, entity_type,
    past_tournament_refs, submitted_by
  ) VALUES (
    v_org_id, v_registered, v_reg_no, p_entity_type,
    p_past_tournament_refs, p_created_by
  )
  RETURNING id INTO v_application_id;

  INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
  VALUES (v_org_id, p_agreement_version, p_created_by);

  INSERT INTO organization_documents (organization_id, storage_path, original_filename, uploaded_by)
  SELECT v_org_id, d->>'storage_path', NULLIF(d->>'original_filename', ''), p_created_by
  FROM jsonb_array_elements(v_docs) d;

  RETURN jsonb_build_object(
    'id',                  v_org_id,
    'application_id',      v_application_id,
    'name',                p_name,
    'status',              'pending',
    'entity_type',         p_entity_type,
    'registration_number', v_reg_no,
    'agreement_version',   p_agreement_version
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION create_organization_application(uuid, varchar, varchar, org_entity_type, varchar, varchar, jsonb, text, jsonb, varchar, text, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION create_organization_application(uuid, varchar, varchar, org_entity_type, varchar, varchar, jsonb, text, jsonb, varchar, text, varchar) TO service_role;

-- Sends a rejected application back for review (#582) as a new
-- organization_applications row: earlier submissions stay as they were. Only
-- the organization's creator can, and only while its latest submission is
-- rejected. The organization's public details are updated in place; the
-- documents become the kept ones (this organization's own; other ids are
-- ignored) plus the new ones, at most 10; the agreement acceptance is
-- recorded if this version isn't already. Returns the storage paths of the
-- documents dropped, for the route to delete from the bucket.
CREATE FUNCTION resubmit_organization_application(
  p_org_id               uuid,
  p_user_id              uuid,
  p_name                 varchar(255),
  p_email                varchar(255),
  p_entity_type          org_entity_type,
  p_registered_name      varchar(255),
  p_agreement_version    varchar(20),
  p_keep_document_ids    uuid[],
  p_new_documents        jsonb,
  p_description          text DEFAULT NULL,
  p_links                jsonb DEFAULT NULL,
  p_phone                varchar(16) DEFAULT NULL,
  p_past_tournament_refs text DEFAULT NULL,
  p_registration_number  varchar(100) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_keep           uuid[] := COALESCE(p_keep_document_ids, '{}');
  v_new_docs       jsonb  := COALESCE(p_new_documents, '[]'::jsonb);
  v_registered     varchar(255) := NULLIF(btrim(p_registered_name), '');
  v_latest         approval_status;
  v_doc_count      integer;
  v_reg_no         varchar(100);
  v_removed        text[];
  v_application_id integer;
BEGIN
  PERFORM 1
    FROM organizations
    WHERE id = p_org_id AND created_by = p_user_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPLICATION_NOT_FOUND: no such application' USING ERRCODE = 'P0002';
  END IF;

  SELECT status INTO v_latest
    FROM organization_applications
    WHERE organization_id = p_org_id
    ORDER BY submitted_at DESC, id DESC
    LIMIT 1;
  IF v_latest IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'APPLICATION_NOT_REJECTED: only a rejected application can be amended'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_registered IS NULL THEN
    RAISE EXCEPTION 'REGISTERED_NAME_REQUIRED: the legal registered name is required'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*) INTO v_doc_count
    FROM organization_documents
    WHERE organization_id = p_org_id AND id = ANY (v_keep);
  v_doc_count := v_doc_count + jsonb_array_length(v_new_docs);

  IF v_doc_count > 10 THEN
    RAISE EXCEPTION 'TOO_MANY_DOCUMENTS: at most 10 documents can be submitted'
      USING ERRCODE = 'P0001';
  END IF;

  v_reg_no := assert_org_entity_documents(p_entity_type, p_registration_number, v_doc_count);

  PERFORM assert_org_name_available(p_name, p_org_id);

  UPDATE organizations
    SET name        = p_name,
        description = p_description,
        links       = p_links,
        email       = p_email,
        phone       = p_phone
    WHERE id = p_org_id;

  INSERT INTO organization_applications (
    organization_id, registered_name, registration_number, entity_type,
    past_tournament_refs, submitted_by
  ) VALUES (
    p_org_id, v_registered, v_reg_no, p_entity_type,
    p_past_tournament_refs, p_user_id
  )
  RETURNING id INTO v_application_id;

  INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
  VALUES (p_org_id, p_agreement_version, p_user_id)
  ON CONFLICT ON CONSTRAINT uq_organizer_agreement_acceptances_version DO NOTHING;

  WITH removed AS (
    DELETE FROM organization_documents
      WHERE organization_id = p_org_id AND NOT (id = ANY (v_keep))
      RETURNING storage_path
  )
  SELECT COALESCE(array_agg(storage_path), '{}') INTO v_removed FROM removed;

  INSERT INTO organization_documents (organization_id, storage_path, original_filename, uploaded_by)
  SELECT p_org_id, d->>'storage_path', NULLIF(d->>'original_filename', ''), p_user_id
  FROM jsonb_array_elements(v_new_docs) d;

  RETURN jsonb_build_object(
    'id',                    p_org_id,
    'application_id',        v_application_id,
    'name',                  p_name,
    'status',                'pending',
    'entity_type',           p_entity_type,
    'registration_number',   v_reg_no,
    'agreement_version',     p_agreement_version,
    'removed_storage_paths', to_jsonb(v_removed)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION resubmit_organization_application(uuid, uuid, varchar, varchar, org_entity_type, varchar, varchar, uuid[], jsonb, text, jsonb, varchar, text, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION resubmit_organization_application(uuid, uuid, varchar, varchar, org_entity_type, varchar, varchar, uuid[], jsonb, text, jsonb, varchar, text, varchar) TO service_role;
