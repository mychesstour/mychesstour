-- =============================================================================
-- MY Chess Tour IDs (#1260)
--
-- Swiss-Manager skips a player who has no national ID when it imports our
-- participant export. Every player gets an ID of ours, such as MY10000001: the
-- country code of their nationality and a number counted per country. It is 10
-- characters, the most Swiss-Manager takes.
--
-- A player gets it when their nationality is first saved, and keeps it for
-- good: a corrected nationality doesn't change it, and it is never given to
-- anyone else. It is stored whole because its letters can then differ from the
-- player's nationality.
-- =============================================================================

-- The last number given out per country. Server only: RLS without a policy.
CREATE TABLE mct_id_counters (
  country     char(2) NOT NULL,
  last_number integer NOT NULL,

  CONSTRAINT mct_id_counters_pkey PRIMARY KEY (country),
  CONSTRAINT chk_mct_id_counters_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_mct_id_counters_last_number CHECK (last_number BETWEEN 10000001 AND 99999999)
);

ALTER TABLE mct_id_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mct_id_counters FROM anon, authenticated;

ALTER TABLE players
  ADD COLUMN mct_id varchar(10),
  ADD CONSTRAINT uq_players_mct_id UNIQUE (mct_id),
  ADD CONSTRAINT chk_players_mct_id_shape
    CHECK (mct_id ~ '^[A-Z]{2}[1-9][0-9]{7}$' AND right(mct_id, 8)::integer >= 10000001);

-- Existing players, oldest first. The triggers are off so this isn't audited as
-- a change to each player and updated_at stays.
ALTER TABLE players DISABLE TRIGGER USER;

UPDATE players p
SET mct_id = n.nationality || n.number
FROM (
  SELECT id, nationality,
         10000000 + row_number() OVER (PARTITION BY nationality ORDER BY created_at, id) AS number
  FROM players
  WHERE nationality IS NOT NULL
) n
WHERE n.id = p.id;

ALTER TABLE players ENABLE TRIGGER USER;

INSERT INTO mct_id_counters (country, last_number)
SELECT left(mct_id, 2), max(right(mct_id, 8)::integer)
FROM players
WHERE mct_id IS NOT NULL
GROUP BY 1;

-- Gives a player their ID when the nationality is first set, and refuses any
-- change to it after that. The counter row is locked until the transaction
-- ends, so two players saved at once get different numbers, and one that is
-- rolled back leaves no gap.
--
-- An ID may be written by hand only on a player who has none, and only one that
-- was already given out: merging two records of one person keeps the ID of the
-- record that goes away. SECURITY DEFINER because sign-up and the session
-- client write players, and neither may read the counters.
CREATE FUNCTION assign_mct_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_number integer;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.mct_id IS NOT NULL THEN
    IF NEW.mct_id IS DISTINCT FROM OLD.mct_id THEN
      RAISE EXCEPTION 'MCT_ID_FIXED: a player''s MCT ID never changes'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.mct_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM mct_id_counters c
      WHERE c.country = left(NEW.mct_id, 2)
        AND c.last_number >= right(NEW.mct_id, 8)::integer
    ) THEN
      RAISE EXCEPTION 'MCT_ID_NOT_ISSUED: % was never given out', NEW.mct_id
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.nationality IS NOT NULL THEN
    INSERT INTO mct_id_counters AS c (country, last_number)
    VALUES (NEW.nationality, 10000001)
    ON CONFLICT (country) DO UPDATE SET last_number = c.last_number + 1
    RETURNING c.last_number INTO v_number;
    NEW.mct_id := NEW.nationality || v_number;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION assign_mct_id() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER assign_mct_id
  BEFORE INSERT OR UPDATE OF nationality, mct_id ON players
  FOR EACH ROW EXECUTE FUNCTION assign_mct_id();

-- As in 518 (#1038), and an old record that has no ID takes the newer one's.
CREATE OR REPLACE FUNCTION approve_profile_claim(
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
  IF v_old.national_rating_id IS NULL AND v_new.national_rating_id IS NOT NULL THEN
    UPDATE players
       SET national_rating_id       = v_new.national_rating_id,
           national_rating_country  = v_new.national_rating_country,
           national_rating_verified = v_new.national_rating_verified
     WHERE id = v_old.id;
  END IF;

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
