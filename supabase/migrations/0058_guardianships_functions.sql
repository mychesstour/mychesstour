-- =============================================================================
-- guardianships: functions (#1087)
--
-- end_aged_out_minor_guardianships writes guardianship_age_out_notices (0062)
-- and reads account_handover (0068); PL/pgSQL resolves them when it runs, and
-- the cron that calls it runs only once the whole set is in place.
-- =============================================================================

-- Can the caller act on behalf of player p_player_id? Yes for themselves, and
-- for a dependent they hold an active guardianship of (#707). A revoked or
-- claimed guardianship stops counting the moment its status changes. Every
-- policy that calls it widens at once: a guardian reads a dependent's
-- player_details, Terms acceptances, OKU verification, consents,
-- registrations, payments, refunds and OKU documents.
--
-- One direction only: a player with a login of their own doesn't gain sight
-- of the guardian's data. SECURITY DEFINER, so it reads guardianships without
-- that table's RLS.
--
-- DO NOT use this for organization_staff, user_global_roles, or any
-- admin-scoped policy. Those are deliberately self-only and must NOT widen
-- when this body changes.
CREATE FUNCTION can_act_for(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_player_id = app_player_id()
      OR EXISTS (SELECT 1 FROM guardianships g
                 WHERE g.guardian_user_id = (SELECT auth.uid())
                   AND g.dependent_player_id = p_player_id
                   AND g.status = 'active');
$$;

-- Whether a player's OKU card is approved, as a PostgREST computed field on
-- players (`players?select=first_name,oku_verified`). Approved OKU status is
-- health data (#1180): a client gets the answer only about players they may act
-- for, and false about anyone else: no error, so a query that also reads public
-- columns still works. The role setting is the one the request came in with;
-- being SECURITY DEFINER changes current_user, not that. Functions the server
-- calls run as service_role and get the real answer.
CREATE FUNCTION oku_verified(players)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (current_setting('role') NOT IN ('anon', 'authenticated') OR can_act_for($1.id))
     AND EXISTS (
       SELECT 1
       FROM oku_verifications
       WHERE player_id = $1.id
         AND status = 'approved'
     );
$$;

REVOKE EXECUTE ON FUNCTION oku_verified(players) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION oku_verified(players) TO anon, authenticated, service_role;

-- A guardian may hold at most 10 active guardianships. Locks the guardian's
-- users row first, so two concurrent inserts for one guardian can't both see
-- 9 and end on 11.
CREATE FUNCTION enforce_guardianship_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_limit  constant integer := 10;
  v_active integer;
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'active'
     AND OLD.guardian_user_id = NEW.guardian_user_id THEN
    RETURN NEW;
  END IF;

  -- Serializes cap checks per guardian. NO KEY UPDATE doesn't conflict with
  -- the KEY SHARE locks foreign keys take, so other rows referencing the
  -- guardian aren't held up.
  PERFORM 1 FROM users WHERE id = NEW.guardian_user_id FOR NO KEY UPDATE;

  SELECT count(*) INTO v_active
  FROM guardianships
  WHERE guardian_user_id = NEW.guardian_user_id
    AND status = 'active'
    AND id <> NEW.id;

  IF v_active >= c_limit THEN
    RAISE EXCEPTION 'GUARDIANSHIP_LIMIT_REACHED: a guardian may act for at most % players', c_limit
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION enforce_guardianship_limit() FROM PUBLIC, anon, authenticated;

-- Helper / guardian exclusivity (#834). A helper acts for a player who needs
-- help with their own account. Letting that player also act for dependents,
-- or help another player, would make the helper the effective manager of
-- people who never chose them. So nobody may hold an active guardianship as a
-- guardian while an active helper guardianship (authorisation_method
-- 'player_invite') exists over their own account.
--
-- Whenever a guardianship becomes active, or its parties or method change
-- while active:
--   - a helper guardianship is refused if the player it is over already acts
--     for anyone (HELPER_HAS_DEPENDENTS). This is the accept step.
--   - any guardianship is refused if its guardian already has a helper
--     (GUARDIAN_HAS_HELPER). This covers create_dependent, re-adding a
--     dependent, and accepting a helper invitation for someone else.
-- It locks both parties' users rows in id order first. create_dependent and
-- create_helper_invitation already lock the player's row, and
-- enforce_guardianship_limit locks the guardian's, so a dependent being added
-- and a helper being accepted for the same player can't both pass. The name
-- sorts before enforce_guardianship_limit, so this trigger takes the locks
-- before that one does and the order stays the same.
CREATE FUNCTION enforce_helper_guardian_exclusive()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_dependent_user  uuid;
  v_guardian_player uuid;
BEGIN
  SELECT user_id INTO v_dependent_user
  FROM players
  WHERE id = NEW.dependent_player_id;

  IF v_dependent_user = NEW.guardian_user_id THEN
    RAISE EXCEPTION 'a player can''t act for themselves'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'active'
     AND OLD.guardian_user_id = NEW.guardian_user_id
     AND OLD.dependent_player_id = NEW.dependent_player_id
     AND OLD.authorisation_method IS NOT DISTINCT FROM NEW.authorisation_method THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM users
  WHERE id IN (NEW.guardian_user_id, v_dependent_user)
  ORDER BY id
  FOR NO KEY UPDATE;

  IF NEW.authorisation_method = 'player_invite' AND EXISTS (
    SELECT 1
    FROM guardianships
    WHERE guardian_user_id = v_dependent_user
      AND status = 'active'
      AND id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'HELPER_HAS_DEPENDENTS: a player who acts for others can''t appoint a helper'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT id INTO v_guardian_player
  FROM players
  WHERE user_id = NEW.guardian_user_id;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_player_id = v_guardian_player
      AND status = 'active'
      AND authorisation_method = 'player_invite'
      AND id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'GUARDIAN_HAS_HELPER: a player who has a helper can''t act for others'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION enforce_helper_guardian_exclusive() FROM PUBLIC, anon, authenticated;

-- The player revokes a helper, or the helper steps down. Either side, at any
-- time; nothing else changes, so registrations and payments the helper made
-- stay as they are. A player with an account can end any active guardianship
-- over them, not only invited ones: an adult with capacity decides who acts
-- for them.
CREATE FUNCTION end_helper_guardianship(
  p_user_id         uuid,
  p_guardianship_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_g     guardianships;
  v_ended text;
BEGIN
  SELECT g.* INTO v_g
  FROM guardianships g
  JOIN players d ON d.id = g.dependent_player_id
  WHERE g.id = p_guardianship_id
    AND g.status = 'active'
    AND (
      g.guardian_user_id = p_user_id
      OR d.user_id = p_user_id
    )
  FOR UPDATE OF g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'HELPER_NOT_FOUND: no active helper relationship with that id for this account'
      USING ERRCODE = 'P0002';
  END IF;

  v_ended := CASE WHEN v_g.guardian_user_id = p_user_id THEN 'helper' ELSE 'player' END;

  UPDATE guardianships
  SET status = 'revoked', revoked_at = now()
  WHERE id = v_g.id;

  RETURN jsonb_build_object(
    'guardianship_id', v_g.id,
    'ended_by', v_ended,
    'guardian_user_id', v_g.guardian_user_id,
    'dependent_player_id', v_g.dependent_player_id
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION end_helper_guardianship(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION end_helper_guardianship(uuid, uuid) TO service_role;

-- A guardian creates a dependent (#712): a player with no login, their
-- details, and a guardianship, in one transaction, with the Terms the guardian
-- accepted for them in terms_acceptances. A minor dependent needs basis
-- minor; an adult one is authorised by the guardian's attestation. Adding a
-- dependent the guardian once revoked (same names and date of birth)
-- reactivates that guardianship instead of creating a duplicate player.
-- p_terms_version comes from legal.ts on the server.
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

-- Whether a minor-basis guardianship's dependent has turned 18 (#721),
-- compared with current_date, the server's UTC date.
CREATE FUNCTION minor_guardianship_aged_out(p_basis guardianship_basis, p_date_of_birth date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_basis = 'minor'
     AND p_date_of_birth IS NOT NULL
     AND eighteenth_birthday(p_date_of_birth) <= current_date;
$$;

REVOKE EXECUTE ON FUNCTION minor_guardianship_aged_out(guardianship_basis, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION minor_guardianship_aged_out(guardianship_basis, date) TO service_role;

-- Revokes minor guardianships whose grace period after the dependent's 18th
-- birthday is over (#721), and records the 'ended' age-out notice for each.
-- A dependent with a pending, unexpired account handover keeps their
-- guardianship until the handover ends, so the handover can still complete.
-- A second pass returns guardianships revoked by the age-out whose 'ended'
-- notice wasn't recorded (an earlier run failed after revoking).
CREATE FUNCTION end_aged_out_minor_guardianships(p_grace_days integer)
RETURNS TABLE (
  guardianship_id     uuid,
  guardian_user_id    uuid,
  dependent_player_id uuid,
  turns_18_on         date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := current_date;
  v_row   record;
BEGIN
  IF p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  FOR v_row IN
    SELECT g.id, g.guardian_user_id, g.dependent_player_id,
           eighteenth_birthday(d.date_of_birth) AS turns_18_on
      FROM guardianships g
      JOIN player_details d ON d.player_id = g.dependent_player_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND eighteenth_birthday(d.date_of_birth) + p_grace_days <= v_today
     ORDER BY g.id
  LOOP
    PERFORM 1 FROM account_handover h
      WHERE h.dependent_player_id = v_row.dependent_player_id
        AND h.status = 'pending'
        AND h.expires_at > now()
      FOR UPDATE;
    CONTINUE WHEN FOUND;

    UPDATE guardianships g
       SET status = 'revoked', revoked_at = now()
     WHERE g.id = v_row.id AND g.status = 'active';
    CONTINUE WHEN NOT FOUND;

    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
      VALUES (v_row.id, 'ended')
      ON CONFLICT DO NOTHING;

    guardianship_id     := v_row.id;
    guardian_user_id    := v_row.guardian_user_id;
    dependent_player_id := v_row.dependent_player_id;
    turns_18_on         := v_row.turns_18_on;
    RETURN NEXT;
  END LOOP;

  RETURN QUERY
  WITH retry AS (
    SELECT g.id, g.guardian_user_id, g.dependent_player_id,
           eighteenth_birthday(d.date_of_birth) AS turns_18_on
      FROM guardianships g
      JOIN player_details d ON d.player_id = g.dependent_player_id
     WHERE g.status = 'revoked'
       AND g.basis = 'minor'
       AND eighteenth_birthday(d.date_of_birth) + p_grace_days <= v_today
       AND g.revoked_at::date >= eighteenth_birthday(d.date_of_birth) + p_grace_days
       AND NOT EXISTS (
         SELECT 1 FROM guardianship_age_out_notices n
          WHERE n.guardianship_id = g.id AND n.stage = 'ended'
       )
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT r.id, 'ended' FROM retry r
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id
  )
  SELECT r.id, r.guardian_user_id, r.dependent_player_id, r.turns_18_on
    FROM recorded rec
    JOIN retry r ON r.id = rec.guardianship_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION end_aged_out_minor_guardianships(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION end_aged_out_minor_guardianships(integer) TO service_role;

-- Account deletion and guardianships (users, #1040). When users.deleted_at is
-- first set:
--   - it is refused while the user is the guardian on an active
--     guardianship: they revoke it or hand the record over first
--     (GUARDIAN_HAS_DEPENDENTS);
--   - every active guardianship over the user's own player is revoked in the
--     same transaction, so a helper's access ends when deletion starts, not
--     30 days later.
CREATE FUNCTION end_guardianships_on_account_deletion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.deleted_at IS NULL OR OLD.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM guardianships
    WHERE guardian_user_id = NEW.id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'GUARDIAN_HAS_DEPENDENTS: revoke or hand over every dependent before deleting the account'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE guardianships g
     SET status = 'revoked', revoked_at = now()
    FROM players p
   WHERE p.user_id = NEW.id
     AND g.dependent_player_id = p.id
     AND g.status = 'active';

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION end_guardianships_on_account_deletion() FROM PUBLIC, anon, authenticated;
