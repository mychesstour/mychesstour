-- =============================================================================
-- A player has at most one active helper (#867).
--
-- A helper is an active guardianship over a player's own account with
-- authorisation_method 'player_invite' (#719). Until now a player could
-- accept any number of them. Now there is one at a time: to change helpers,
-- the player removes the current one first. Guardianships established another
-- way (guardian_attestation, document) don't count towards the limit.
--
--   uq_guardianships_one_active_helper  the guarantee: a partial unique index
--     on dependent_user_id over active 'player_invite' rows.
--   create_helper_invitation  refuses while the player has a helper
--     (PLAYER_HAS_HELPER), so nobody is sent an invitation that can't be
--     accepted. Inviting the current helper again still says
--     HELPER_ALREADY_ACTIVE, which is checked first.
--   accept_helper_invitation  refuses when the player already has a
--     different helper (PLAYER_HAS_HELPER), and leaves the invitation open.
--     It now locks the helper's and the player's users rows in id order (the
--     order enforce_helper_guardian_exclusive uses), so two invitations
--     accepted at once for the same player can't both pass the check; the
--     index catches anything that gets past it. When an accept succeeds, the
--     player's other pending invitations are revoked (responded_by NULL: the
--     system closed them, not a person), so none is left open that could
--     never be accepted.
--
-- Staging had no player with two active helpers when this was written. If the
-- index fails to build, find them with:
--   SELECT dependent_user_id, count(*) FROM guardianships
--   WHERE status = 'active' AND authorisation_method = 'player_invite'
--   GROUP BY 1 HAVING count(*) > 1;
-- =============================================================================

CREATE UNIQUE INDEX uq_guardianships_one_active_helper
  ON guardianships (dependent_user_id)
  WHERE status = 'active' AND authorisation_method = 'player_invite';

CREATE OR REPLACE FUNCTION create_helper_invitation(
  p_player_user_id uuid,
  p_email          text,
  p_relationship   guardianship_relationship,
  p_token_hash     text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_email      text := lower(btrim(p_email));
  v_expires_at timestamptz := now() + interval '72 hours';
  v_player     users;
  v_id         uuid;
BEGIN
  SELECT * INTO v_player
  FROM users
  WHERE id = p_player_user_id
  FOR NO KEY UPDATE;

  IF NOT FOUND
     OR v_player.account_type <> 'self'
     OR v_player.auth_user_id IS NULL
     OR v_player.deleted_at IS NOT NULL
     OR self_managed_minor(p_player_user_id) THEN
    RAISE EXCEPTION 'HELPER_INVITE_NOT_ALLOWED: only a self-managed account aged 18 or over can invite a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE guardian_user_id = p_player_user_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'HELPER_HAS_DEPENDENTS: a player who acts for others can''t appoint a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(v_email, '') = '' OR strpos(v_email, '@') < 2 THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: a valid email address is required'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_relationship = 'legal_guardian' THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: a helper can''t be invited as a legal guardian'
      USING ERRCODE = 'P0001';
  END IF;

  IF canonical_email(v_email) = canonical_email(v_player.email) THEN
    RAISE EXCEPTION 'HELPER_SELF: you can''t invite yourself as your own helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships g
    JOIN users h ON h.id = g.guardian_user_id
    WHERE g.dependent_user_id = p_player_user_id
      AND g.status = 'active'
      AND h.deleted_at IS NULL
      AND h.email_canonical = canonical_email(v_email)
  ) THEN
    RAISE EXCEPTION 'HELPER_ALREADY_ACTIVE: this person already helps you'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_user_id = p_player_user_id
      AND status = 'active'
      AND authorisation_method = 'player_invite'
  ) THEN
    RAISE EXCEPTION 'PLAYER_HAS_HELPER: a player can have only one helper at a time'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE helper_invitations
  SET token_hash   = p_token_hash,
      relationship = p_relationship,
      created_at   = now(),
      expires_at   = v_expires_at
  WHERE player_user_id = p_player_user_id
    AND email = v_email
    AND status = 'pending'
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    INSERT INTO helper_invitations (
      player_user_id, email, relationship, token_hash, expires_at
    ) VALUES (
      p_player_user_id, v_email, p_relationship, p_token_hash, v_expires_at
    )
    RETURNING id INTO v_id;
  END IF;

  RETURN jsonb_build_object(
    'invitation_id', v_id,
    'email', v_email,
    'expires_at', v_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION accept_helper_invitation(
  p_token_hash     text,
  p_helper_user_id uuid,
  p_terms_version  text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_inv          helper_invitations;
  v_helper       users;
  v_player       users;
  v_existing     guardianships;
  v_guardianship uuid;
BEGIN
  SELECT * INTO v_inv
  FROM helper_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: no invitation for this link'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status
      USING ERRCODE = 'P0001';
  END IF;
  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: this invitation expired at %', v_inv.expires_at
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_helper FROM users WHERE id = p_helper_user_id;
  IF NOT FOUND
     OR v_helper.deleted_at IS NOT NULL
     OR v_helper.email IS NULL
     OR canonical_email(v_helper.email) <> canonical_email(v_inv.email) THEN
    RAISE EXCEPTION 'INVITATION_WRONG_ACCOUNT: this invitation was sent to a different address'
      USING ERRCODE = '42501';
  END IF;

  IF v_helper.id = v_inv.player_user_id THEN
    RAISE EXCEPTION 'HELPER_SELF: you can''t be your own helper'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_helper.account_type <> 'self'
     OR v_helper.auth_user_id IS NULL
     OR self_managed_minor(v_helper.id) THEN
    RAISE EXCEPTION 'HELPER_NOT_ELIGIBLE: a helper must hold their own account and be 18 or over'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM users WHERE id = v_inv.player_user_id;
  IF v_player.deleted_at IS NOT NULL
     OR v_player.account_type <> 'self'
     OR v_player.auth_user_id IS NULL THEN
    RAISE EXCEPTION 'HELPER_INVITE_NOT_ALLOWED: this player can no longer be helped through an invitation'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(btrim(p_terms_version), '') = '' THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: the helper must accept the Terms'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM users
  WHERE id IN (v_helper.id, v_inv.player_user_id)
  ORDER BY id
  FOR NO KEY UPDATE;

  SELECT * INTO v_existing
  FROM guardianships
  WHERE guardian_user_id = v_helper.id
    AND dependent_user_id = v_inv.player_user_id
  FOR UPDATE;

  IF FOUND AND v_existing.status = 'active' THEN
    RAISE EXCEPTION 'HELPER_ALREADY_ACTIVE: you already help this player'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_user_id = v_inv.player_user_id
      AND status = 'active'
      AND authorisation_method = 'player_invite'
  ) THEN
    RAISE EXCEPTION 'PLAYER_HAS_HELPER: this player already has a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_existing.id IS NOT NULL THEN
    UPDATE guardianships
    SET status               = 'active',
        revoked_at           = NULL,
        relationship         = v_inv.relationship,
        basis                = 'authorised',
        authorisation_method = 'player_invite',
        terms_version        = p_terms_version,
        terms_accepted_at    = now()
    WHERE id = v_existing.id;
    v_guardianship := v_existing.id;
  ELSE
    INSERT INTO guardianships (
      guardian_user_id, dependent_user_id, relationship, basis,
      authorisation_method, terms_version, terms_accepted_at
    ) VALUES (
      v_helper.id, v_inv.player_user_id, v_inv.relationship, 'authorised',
      'player_invite', p_terms_version, now()
    )
    RETURNING id INTO v_guardianship;
  END IF;

  UPDATE helper_invitations
  SET status          = 'accepted',
      responded_at    = now(),
      responded_by    = v_helper.id,
      guardianship_id = v_guardianship
  WHERE id = v_inv.id;

  UPDATE helper_invitations
  SET status       = 'revoked',
      responded_at = now(),
      responded_by = NULL
  WHERE player_user_id = v_inv.player_user_id
    AND status = 'pending'
    AND id <> v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id', v_inv.id,
    'guardianship_id', v_guardianship,
    'player_user_id', v_inv.player_user_id
  );
END;
$$;
