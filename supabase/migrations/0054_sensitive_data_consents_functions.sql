-- =============================================================================
-- sensitive_data_consents: functions (#1086)
--
-- record_sensitive_data_consent reads guardianships and calls
-- minor_guardianship_aged_out, which come with guardianships (0057, 0058).
-- PL/pgSQL resolves them when it runs, not when it is created, and nothing
-- calls it before then.
-- =============================================================================

-- "May we hold this kind of data for this player right now?": true only when
-- their newest row for the category is a grant not withdrawn. Deliberately NOT
-- SECURITY DEFINER, so it sees only what the caller's RLS allows: the storage
-- policy on oku-documents calls it as the uploading user, who can read the
-- player's rows, and the service-role functions bypass RLS. As a definer
-- function anyone could ask it about anyone, and whether a stranger has
-- agreed to share health data is itself health data.
CREATE FUNCTION has_sensitive_data_consent(
  p_player_id uuid,
  p_category  sensitive_data_category
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT withdrawn_at IS NULL
    FROM sensitive_data_consents
    WHERE player_id = p_player_id AND category = p_category
    ORDER BY id DESC
    LIMIT 1
  ), false);
$$;

-- The only write path for the log. p_recorded_by is who acts: the player
-- themself (their own account; the default when it is omitted) or a guardian
-- or helper under an active guardianship, whose basis is recorded with the
-- row (#717). A guardian whose minor-basis authority has aged out may still
-- withdraw but not grant (AGED_OUT, #721). It locks the players row, so a grant
-- and a withdrawal can't interleave, and changes the log only when the
-- position changes: re-granting the same wording by the same person, or
-- withdrawing what isn't held, is a no-op that returns false. A grant of NEWER
-- wording is written, so the log shows the player agreed to it. p_version must
-- come from legal.ts on the server, never the request.
--
-- A grant adds a row; a withdrawal stamps withdrawn_at, withdrawn_by and
-- withdrawn_on_behalf_basis on the current grant. Withdrawing health consent
-- deletes the player's oku_verifications row in the same transaction; the
-- caller reads its document_path first and removes the file from the
-- oku-documents bucket.
CREATE FUNCTION record_sensitive_data_consent(
  p_player_id   uuid,
  p_category    sensitive_data_category,
  p_granted     boolean,
  p_version     varchar(20) DEFAULT NULL,
  p_recorded_by uuid        DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player_user uuid;
  v_actor       uuid;
  v_basis       guardianship_basis;
  v_latest      sensitive_data_consents;
BEGIN
  -- A player whose account is deleted counts as gone.
  SELECT p.user_id INTO v_player_user
    FROM players p
    WHERE p.id = p_player_id
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id AND u.deleted_at IS NOT NULL)
    FOR UPDATE OF p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'player % not found', p_player_id USING ERRCODE = 'P0002';
  END IF;

  IF p_granted IS NULL THEN
    RAISE EXCEPTION 'p_granted is required' USING ERRCODE = '22023';
  END IF;

  IF p_granted AND p_version IS NULL THEN
    RAISE EXCEPTION 'a consent grant must name the version agreed to'
      USING ERRCODE = '22023';
  END IF;

  v_actor := COALESCE(p_recorded_by, v_player_user);

  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'NOT_GUARDIAN: a player with no account has their consent recorded by a guardian'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor IS DISTINCT FROM v_player_user THEN
    SELECT basis INTO v_basis
      FROM guardianships
      WHERE guardian_user_id = v_actor
        AND dependent_player_id = p_player_id
        AND status = 'active'
      FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_GUARDIAN: only the player or someone acting for them can record their consent'
        USING ERRCODE = '42501';
    END IF;

    IF p_granted AND minor_guardianship_aged_out(
         v_basis,
         (SELECT date_of_birth FROM player_details WHERE player_id = p_player_id)
       ) THEN
      RAISE EXCEPTION 'AGED_OUT: the player has turned 18 and gives their own consent'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO v_latest
    FROM sensitive_data_consents
    WHERE player_id = p_player_id AND category = p_category
    ORDER BY id DESC
    LIMIT 1;

  IF p_granted THEN
    IF FOUND AND v_latest.withdrawn_at IS NULL AND v_latest.version = p_version
       AND v_latest.granted_by IS NOT DISTINCT FROM v_actor
       AND v_latest.on_behalf_basis IS NOT DISTINCT FROM v_basis THEN
      RETURN false;
    END IF;

    INSERT INTO sensitive_data_consents
        (player_id, category, version, granted_by, on_behalf_basis)
      VALUES (p_player_id, p_category, p_version, v_actor, v_basis);
    RETURN true;
  END IF;

  IF NOT FOUND OR v_latest.withdrawn_at IS NOT NULL THEN
    RETURN false;
  END IF;

  UPDATE sensitive_data_consents
    SET withdrawn_at = now(),
        withdrawn_by = v_actor,
        withdrawn_on_behalf_basis = v_basis
    WHERE id = v_latest.id;

  IF p_category = 'health' THEN
    DELETE FROM oku_verifications WHERE player_id = p_player_id;
  END IF;

  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION record_sensitive_data_consent(uuid, sensitive_data_category, boolean, varchar, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_sensitive_data_consent(uuid, sensitive_data_category, boolean, varchar, uuid) TO service_role;

-- A consent row is evidence: correcting one would rewrite what the player
-- agreed to. The only changes a row takes are its withdrawal (withdrawn_at,
-- withdrawn_by and withdrawn_on_behalf_basis set once, on a grant not yet
-- withdrawn) and an account deletion setting granted_by or withdrawn_by NULL
-- (their foreign keys are ON DELETE SET NULL). DELETE isn't guarded: the
-- cascade from players removes a deleted player's rows.
CREATE FUNCTION guard_consent_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_mutable constant text[] := ARRAY['granted_by', 'withdrawn_at', 'withdrawn_by', 'withdrawn_on_behalf_basis'];
BEGIN
  IF (to_jsonb(NEW) - v_mutable) IS DISTINCT FROM (to_jsonb(OLD) - v_mutable)
     OR (NEW.granted_by IS DISTINCT FROM OLD.granted_by AND NEW.granted_by IS NOT NULL)
     OR (OLD.withdrawn_at IS NOT NULL AND (
           NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at
           OR NEW.withdrawn_on_behalf_basis IS DISTINCT FROM OLD.withdrawn_on_behalf_basis
           OR (NEW.withdrawn_by IS DISTINCT FROM OLD.withdrawn_by AND NEW.withdrawn_by IS NOT NULL)))
     OR (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NULL
         AND (NEW.withdrawn_by IS NOT NULL OR NEW.withdrawn_on_behalf_basis IS NOT NULL)) THEN
    RAISE EXCEPTION 'sensitive_data_consents rows are immutable except for their withdrawal; record a new grant instead'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

-- on_behalf_basis is NULL exactly when the player is granted_by's own player,
-- checked when the grant is recorded; withdrawn_on_behalf_basis likewise for
-- withdrawn_by, checked when it is withdrawn. Not re-checked when an account
-- deletion sets either actor NULL.
CREATE FUNCTION check_sensitive_data_consent_basis()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND (NEW.on_behalf_basis IS NULL) <> EXISTS (
       SELECT 1 FROM players WHERE id = NEW.player_id AND user_id = NEW.granted_by
     ) THEN
    RAISE EXCEPTION 'CONSENT_BASIS_MISMATCH: on_behalf_basis must be NULL exactly when the player is granted_by''s own player'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.withdrawn_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.withdrawn_at IS NULL)
     AND (NEW.withdrawn_on_behalf_basis IS NULL) <> EXISTS (
       SELECT 1 FROM players WHERE id = NEW.player_id AND user_id = NEW.withdrawn_by
     ) THEN
    RAISE EXCEPTION 'CONSENT_BASIS_MISMATCH: withdrawn_on_behalf_basis must be NULL exactly when the player is withdrawn_by''s own player'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_sensitive_data_consent_basis() FROM PUBLIC, anon, authenticated;
