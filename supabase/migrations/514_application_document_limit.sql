-- =============================================================================
-- 514 — At most 10 documents on a first application (#1055)
--
-- create_organization_application (263) inserted every document it was given;
-- only the API counted them. It now raises the TOO_MANY_DOCUMENTS that
-- resubmit_organization_application already raises, before anything is
-- inserted. The rest of the function is unchanged.
-- =============================================================================

CREATE OR REPLACE FUNCTION create_organization_application(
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
