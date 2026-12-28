-- =============================================================================
-- 504 — An identity document for every player (#1037)
--
-- One person, one player record: the same person can't be added by two
-- accounts. player_details already had id_type, id_hash and id_last4, which
-- nothing filled.
--
-- id_hash is the HMAC-SHA256 (hex) of the country and the normalised number,
-- made by the app with a secret the database never sees (IDENTITY_HASH_KEY).
-- The number itself is never stored. Two countries can issue the same passport
-- number, so the country is part of what's hashed: players.nationality for a
-- passport, always MY for an nric (MyKad or MyKid). The app also checks the
-- number's format, and a MyKad against the date of birth, because the hash
-- can't be checked here.
--
-- The columns stay optional: an account holder gives their document later than
-- signup. Adding a dependent needs one.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE player_details
  ADD CONSTRAINT chk_player_details_identity_complete
    CHECK (num_nonnulls(id_type, id_hash, id_last4) IN (0, 3)),
  ADD CONSTRAINT chk_player_details_id_hash_hex
    CHECK (id_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT uq_player_details_identity
    UNIQUE (id_type, id_hash);

-- What gets masked in each audited table's snapshot: the one place that
-- decides it, called by audit_trigger_func on the way in. Tables not listed
-- come back unchanged. A new sensitive column belongs here in the same
-- migration that adds it.
--   player_details.id_hash: identifies a person across records, so it is
--     masked; id_type and id_last4 are what the player is shown.
--   organization_bank_accounts.account_number: masked to the last 4 digits,
--     as the row's own redaction does.
--   oku_verifications.document_path: left out of the snapshot. It is
--     capability-bearing (anyone holding it can be issued a signed URL to the
--     card) and the card is health data.
--   organization_documents.storage_path, original_filename: capability-
--     bearing, and an uploader's file name for an identity document is often
--     the IC number or full name. Filename rule: only the extension survives.
--   organization_invitations, helper_invitations, account_handover
--     token_hash: a hash of a live link token; masked so the trail can't be
--     used to match a token.
CREATE OR REPLACE FUNCTION redact_audit_snapshot(p_table_name text, p_data jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_table_name
    WHEN 'player_details' THEN
      redact_jsonb_columns(p_data, ARRAY['id_hash'])
    WHEN 'oku_verifications' THEN
      p_data - 'document_path'
    WHEN 'organization_bank_accounts' THEN
      redact_jsonb_columns(p_data, ARRAY['account_number'])
    WHEN 'organization_documents' THEN
      redact_jsonb_filenames(p_data, ARRAY['storage_path', 'original_filename'])
    WHEN 'organization_invitations' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    WHEN 'helper_invitations' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    WHEN 'account_handover' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    ELSE p_data
  END;
$$;

DROP FUNCTION create_dependent(uuid, text, text, date, guardianship_relationship, guardianship_basis, text, gender, text, text);

-- A guardian creates a dependent (#712): a player with no login, their
-- details, and a guardianship, in one transaction, with the Terms the guardian
-- accepted for them in terms_acceptances. A minor dependent needs basis
-- minor; an adult one is authorised by the guardian's attestation.
-- p_terms_version comes from legal.ts on the server.
--
-- An identity document is required (#1037). One that belongs to any other
-- player is refused by uq_player_details_identity (23505).
--
-- Adding a dependent the guardian once revoked reactivates that guardianship
-- instead of creating a duplicate player. It's the same dependent if the
-- document matches, or the names and date of birth do (someone may have both a
-- MyKad and a passport). The document already on file is kept, since it can
-- only be set once; one without a document gets this one, and the nationality
-- hashed with it if theirs is missing.
CREATE FUNCTION create_dependent(
  p_guardian_user_id uuid,
  p_first_name       text,
  p_last_name        text,
  p_date_of_birth    date,
  p_relationship     guardianship_relationship,
  p_basis            guardianship_basis,
  p_terms_version    text,
  p_id_type          id_type,
  p_id_hash          text,
  p_id_last4         text,
  p_gender           gender DEFAULT NULL,
  p_nationality      text DEFAULT NULL,
  p_contact_email    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_today         date := current_date;
  v_first_name    text := btrim(p_first_name);
  v_last_name     text := btrim(p_last_name);
  v_nationality   text := NULLIF(btrim(p_nationality), '');
  v_contact_email text := NULLIF(lower(btrim(p_contact_email)), '');
  v_method        guardianship_authorisation_method;
  v_existing      record;
  v_dependent_id  uuid;
  v_guardianship  uuid;
BEGIN
  PERFORM 1
  FROM users
  WHERE id = p_guardian_user_id
    AND deleted_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GUARDIAN_NOT_ELIGIBLE: only a live account can add dependents'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(v_first_name, '') = '' OR coalesce(v_last_name, '') = '' THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: first and last name are required'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_date_of_birth IS NULL OR p_date_of_birth > v_today THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: a date of birth on or before today is required'
      USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(btrim(p_terms_version), '') = '' THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: the guardian must accept the Terms'
      USING ERRCODE = 'P0001';
  END IF;
  IF num_nonnulls(p_id_type, p_id_hash, p_id_last4) < 3 THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: an identity document is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_basis = 'minor' THEN
    IF eighteenth_birthday(p_date_of_birth) <= v_today THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis minor needs a dependent under 18'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_contact_email IS NOT NULL THEN
      RAISE EXCEPTION 'INVALID_DEPENDENT: only an adult dependent may have a contact email'
        USING ERRCODE = 'P0001';
    END IF;
    v_method := NULL;
  ELSE
    IF eighteenth_birthday(p_date_of_birth) > v_today THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis % needs a dependent aged 18 or over', p_basis
        USING ERRCODE = 'P0001';
    END IF;
    v_method := 'guardian_attestation';
  END IF;

  SELECT g.id AS guardianship_id, g.status, p.id AS dependent_id
  INTO v_existing
  FROM guardianships g
  JOIN players p ON p.id = g.dependent_player_id
  JOIN player_details d ON d.player_id = p.id
  CROSS JOIN LATERAL (
    SELECT coalesce(
      d.id_type = p_id_type AND d.id_hash = p_id_hash,
      false
    ) AS same_document
  ) m
  WHERE g.guardian_user_id = p_guardian_user_id
    AND p.user_id IS NULL
    AND d.date_of_birth = p_date_of_birth
    AND (
      m.same_document
      OR (lower(p.first_name) = lower(v_first_name) AND lower(p.last_name) = lower(v_last_name))
    )
    AND g.status IN ('active', 'revoked')
  ORDER BY (g.status = 'active') DESC, m.same_document DESC, g.created_at
  LIMIT 1
  FOR UPDATE OF g;

  IF FOUND THEN
    IF v_existing.status = 'active' THEN
      RAISE EXCEPTION 'DEPENDENT_EXISTS: this dependent is already on your account'
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE guardianships
    SET status               = 'active',
        revoked_at           = NULL,
        relationship         = p_relationship,
        basis                = p_basis,
        authorisation_method = v_method
    WHERE id = v_existing.guardianship_id;

    UPDATE player_details
    SET contact_email = v_contact_email
    WHERE player_id = v_existing.dependent_id
      AND contact_email IS DISTINCT FROM v_contact_email;

    UPDATE player_details
    SET id_type  = p_id_type,
        id_hash  = p_id_hash,
        id_last4 = p_id_last4
    WHERE player_id = v_existing.dependent_id
      AND id_hash IS NULL;
    IF FOUND THEN
      UPDATE players
      SET nationality = v_nationality
      WHERE id = v_existing.dependent_id
        AND nationality IS NULL
        AND v_nationality IS NOT NULL;
    END IF;

    INSERT INTO terms_acceptances (version, accepted_by, on_behalf, on_behalf_basis)
    VALUES (p_terms_version, p_guardian_user_id, v_existing.dependent_id, p_basis)
    ON CONFLICT ON CONSTRAINT uq_terms_acceptances_version DO NOTHING;

    RETURN jsonb_build_object(
      'dependent_id', v_existing.dependent_id,
      'guardianship_id', v_existing.guardianship_id,
      'reactivated', true
    );
  END IF;

  INSERT INTO players (first_name, last_name, gender, nationality)
  VALUES (v_first_name, v_last_name, p_gender, v_nationality)
  RETURNING id INTO v_dependent_id;

  INSERT INTO player_details (
    player_id, date_of_birth, contact_email, id_type, id_hash, id_last4
  ) VALUES (
    v_dependent_id, p_date_of_birth, v_contact_email,
    p_id_type, p_id_hash, p_id_last4
  );

  INSERT INTO guardianships (
    guardian_user_id, dependent_player_id, relationship, basis, authorisation_method
  ) VALUES (
    p_guardian_user_id, v_dependent_id, p_relationship, p_basis, v_method
  )
  RETURNING id INTO v_guardianship;

  INSERT INTO terms_acceptances (version, accepted_by, on_behalf, on_behalf_basis)
  VALUES (p_terms_version, p_guardian_user_id, v_dependent_id, p_basis);

  RETURN jsonb_build_object(
    'dependent_id', v_dependent_id,
    'guardianship_id', v_guardianship,
    'reactivated', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION create_dependent(uuid, text, text, date, guardianship_relationship, guardianship_basis, text, id_type, text, text, gender, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION create_dependent(uuid, text, text, date, guardianship_relationship, guardianship_basis, text, id_type, text, text, gender, text, text) TO service_role;
