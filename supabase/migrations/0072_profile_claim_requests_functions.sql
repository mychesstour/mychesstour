-- =============================================================================
-- profile_claim_requests: functions (#1038)
-- approve_profile_claim moves rows of later tables (registrations,
-- tournament_prizes); PL/pgSQL resolves them when it runs.
-- =============================================================================

-- A player can lose their guardian without getting an account of their own:
-- the guardian removed them, closed their account, or they turned 18. Their
-- record stays, and when they later sign up they get a second, empty one. This
-- lets them ask for the old record, and an admin decides (#1038).
--
-- Records the request when the name and the identity document match an old
-- record, and returns it so the server can email the admins once (#1263). NULL
-- when nothing matches or one is already pending. The server never passes that
-- on, so the form can't be used to find out whether a person has a record here.
-- users.profile_claim_requested_at is stamped either way.
--
-- Names are compared without case and without spaces, so "Tan Wei  Ming" and
-- "tan weiming" are the same.
CREATE FUNCTION request_profile_claim(
  p_user_id    uuid,
  p_first_name text,
  p_last_name  text,
  p_id_type    id_type,
  p_id_hash    text
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_request_id uuid;
BEGIN
  UPDATE users
     SET profile_claim_requested_at = now()
   WHERE id = p_user_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: only a live account can claim a profile'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO profile_claim_requests (player_id, user_id)
  SELECT p.id, p_user_id
  FROM players p
  JOIN player_details d ON d.player_id = p.id
  WHERE d.id_type = p_id_type
    AND d.id_hash = p_id_hash
    AND p.user_id IS NULL
    AND eighteenth_birthday(d.date_of_birth) <= current_date
    AND lower(regexp_replace(p.first_name || p.last_name, '\s', '', 'g'))
        = lower(regexp_replace(p_first_name || p_last_name, '\s', '', 'g'))
    AND NOT EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.dependent_player_id = p.id AND g.status = 'active'
    )
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_request_id;

  RETURN v_request_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION request_profile_claim(uuid, text, text, id_type, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION request_profile_claim(uuid, text, text, id_type, text) TO service_role;

-- Approves a pending request, in one transaction. Checks again, under lock,
-- what may have changed since it was made: the claimant still has a live
-- account, and the old record has no account and nobody acting for it
-- (CLAIM_NOT_ALLOWED).
--
-- What each side keeps:
--   - the record itself keeps its id, so its results and entries stay where
--     they are; what the newer one holds is moved onto it, and the newer one
--     is deleted;
--   - the MCT ID: the old record's, or the newer one's if it has none (#1260);
--   - national rating ids: the old record's, plus the newer one's for each
--     country it has none for (#1247);
--   - personal details: the old record's, filled in from the newer one where
--     the old one has none. The identity document is the old record's, which
--     is the one that matched;
--   - the OKU card: the newer one, if the claimant submitted one, with their
--     own consent. Else the old one stays;
--   - entries, prizes, Terms accepted, consents and helpers: both.
-- Two entries in one tournament can't be merged, so the approval is refused
-- (CLAIM_SAME_TOURNAMENT).
--
-- A player's files sit in a folder named after the player id, and SQL can't
-- move them. The server copies them to the old record's folder first and says
-- which ones it copied; when the claimant changed one in between, the approval
-- is refused (CLAIM_FILES_CHANGED) and can be tried again.
--
-- Returns the newer record's id, so the server can delete its files.
CREATE FUNCTION approve_profile_claim(
  p_request_id         uuid,
  p_admin_id           uuid,
  p_oku_document_path  text DEFAULT NULL,
  p_avatar_path        text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_request  profile_claim_requests;
  v_old      players;
  v_new      players;
  v_card     oku_verifications;
  v_terms    terms_acceptances[];
  v_consents sensitive_data_consents[];
  v_national player_national_rating_ids[];
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.profile_claim.review');

  SELECT * INTO v_request
  FROM profile_claim_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_NOT_FOUND: no profile claim with that id'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'CLAIM_REVIEWED: this claim was already %', v_request.status
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM users
  WHERE id = v_request.user_id AND deleted_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: the claimant''s account is closed'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM players
  WHERE id = v_request.player_id OR user_id = v_request.user_id
  ORDER BY id
  FOR UPDATE;
  SELECT * INTO v_old FROM players WHERE id = v_request.player_id;
  SELECT * INTO v_new FROM players WHERE user_id = v_request.user_id;

  IF v_old.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: the profile already has an account'
      USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM guardianships
    WHERE dependent_player_id = v_old.id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: somebody acts for this player'
      USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM registrations a
    JOIN registrations b ON b.tournament_id = a.tournament_id
    WHERE a.player_id = v_old.id AND b.player_id = v_new.id
  ) THEN
    RAISE EXCEPTION 'CLAIM_SAME_TOURNAMENT: both profiles have an entry in the same tournament'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_card FROM oku_verifications WHERE player_id = v_new.id FOR UPDATE;
  IF v_card.document_path IS DISTINCT FROM p_oku_document_path
     OR v_new.avatar_path IS DISTINCT FROM p_avatar_path THEN
    RAISE EXCEPTION 'CLAIM_FILES_CHANGED: the claimant changed a file during the approval'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE registrations SET player_id = v_old.id WHERE player_id = v_new.id;
  UPDATE tournament_prizes SET winner = v_old.id WHERE winner = v_new.id;

  -- A person who once added themselves as their own dependent would now act for
  -- themselves, and a former guardian of the old record may be the claimant's
  -- helper today: one row per pair, and the helper's is the current one.
  DELETE FROM guardianships g
  WHERE g.dependent_player_id = v_old.id
    AND (g.guardian_user_id = v_request.user_id
         OR g.guardian_user_id IN (SELECT h.guardian_user_id FROM guardianships h
                                    WHERE h.dependent_player_id = v_new.id));
  UPDATE guardianships SET dependent_player_id = v_old.id
  WHERE dependent_player_id = v_new.id;

  -- Rows of these two are never edited, so they are written again for the old
  -- record, with their own dates.
  SELECT array_agg(t ORDER BY t.id) INTO v_terms
  FROM terms_acceptances t WHERE t.on_behalf = v_new.id;
  SELECT array_agg(c ORDER BY c.id) INTO v_consents
  FROM sensitive_data_consents c WHERE c.player_id = v_new.id;

  SELECT array_agg(n) INTO v_national
  FROM player_national_rating_ids n WHERE n.player_id = v_new.id;

  DELETE FROM players WHERE id = v_new.id;

  UPDATE player_details SET contact_email = NULL
  WHERE player_id = v_old.id AND contact_email IS NOT NULL;

  UPDATE players
     SET user_id     = v_request.user_id,
         gender      = coalesce(v_old.gender, v_new.gender),
         nationality = coalesce(v_old.nationality, v_new.nationality),
         mct_id      = coalesce(v_old.mct_id, v_new.mct_id),
         avatar_path = coalesce(
           replace(v_new.avatar_path, v_new.id::text, v_old.id::text),
           v_old.avatar_path)
   WHERE id = v_old.id;
  IF v_old.fide_id IS NULL AND v_new.fide_id IS NOT NULL THEN
    UPDATE players
       SET fide_id = v_new.fide_id, fide_rating_verified = v_new.fide_rating_verified
     WHERE id = v_old.id;
  END IF;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified, updated_at)
  SELECT v_old.id, n.country, n.national_rating_id, n.verified, n.updated_at
  FROM unnest(v_national) n
  ON CONFLICT (player_id, country) DO NOTHING;

  INSERT INTO terms_acceptances (version, accepted_by, accepted_at, on_behalf, on_behalf_basis)
  SELECT t.version, t.accepted_by, t.accepted_at, v_old.id, t.on_behalf_basis
  FROM unnest(v_terms) t
  ON CONFLICT DO NOTHING;

  -- The player's own consent replaces one their guardian gave.
  UPDATE sensitive_data_consents c
     SET withdrawn_at = now(), withdrawn_by = v_request.user_id
   WHERE c.player_id = v_old.id
     AND c.withdrawn_at IS NULL
     AND EXISTS (SELECT 1 FROM unnest(v_consents) n
                  WHERE n.category = c.category AND n.withdrawn_at IS NULL);
  INSERT INTO sensitive_data_consents (
    player_id, category, version, granted_by, on_behalf_basis, created_at,
    withdrawn_at, withdrawn_by, withdrawn_on_behalf_basis
  )
  SELECT v_old.id, n.category, n.version, n.granted_by, n.on_behalf_basis, n.created_at,
         n.withdrawn_at, n.withdrawn_by, n.withdrawn_on_behalf_basis
  FROM unnest(v_consents) n
  ORDER BY n.id;

  IF v_card.player_id IS NOT NULL THEN
    DELETE FROM oku_verifications WHERE player_id = v_old.id;
    INSERT INTO oku_verifications (
      player_id, status, document_path, submitted_by, submitted_at,
      reviewed_by, reviewed_at, review_note
    ) VALUES (
      v_old.id, v_card.status,
      replace(v_card.document_path, v_new.id::text, v_old.id::text),
      v_card.submitted_by, v_card.submitted_at,
      v_card.reviewed_by, v_card.reviewed_at, v_card.review_note
    );
  END IF;

  UPDATE profile_claim_requests
     SET status = 'approved', reviewed_by = p_admin_id, reviewed_at = now()
   WHERE id = v_request.id;

  RETURN v_new.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION approve_profile_claim(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION approve_profile_claim(uuid, uuid, text, text) TO service_role;

CREATE FUNCTION reject_profile_claim(
  p_request_id  uuid,
  p_admin_id    uuid,
  p_review_note text
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.profile_claim.review');

  IF coalesce(btrim(p_review_note), '') = '' THEN
    RAISE EXCEPTION 'REASON_REQUIRED: a rejection needs a reason'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE profile_claim_requests
     SET status      = 'rejected',
         reviewed_by = p_admin_id,
         reviewed_at = now(),
         review_note = btrim(p_review_note)
   WHERE id = p_request_id AND status = 'pending';
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM profile_claim_requests WHERE id = p_request_id) THEN
      RAISE EXCEPTION 'CLAIM_REVIEWED: this claim was already reviewed'
        USING ERRCODE = 'P0001';
    END IF;
    RAISE EXCEPTION 'CLAIM_NOT_FOUND: no profile claim with that id'
      USING ERRCODE = 'P0002';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION reject_profile_claim(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION reject_profile_claim(uuid, uuid, text) TO service_role;

-- A review ends the wait: the player has been emailed the decision, so the
-- date goes. It goes whatever else they asked for, because keeping it only
-- while another request is pending would show that one matched.
CREATE FUNCTION clear_profile_claim_requested_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE users SET profile_claim_requested_at = NULL WHERE id = NEW.user_id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION clear_profile_claim_requested_at() FROM PUBLIC, anon, authenticated;
