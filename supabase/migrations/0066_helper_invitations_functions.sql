-- =============================================================================
-- helper_invitations: functions (#1089)
-- =============================================================================

-- INVALID_EMAIL (22023) unless the value has the shape of an email address.
-- Called by create_helper_invitation and the account handover.
CREATE FUNCTION assert_email_shaped(p_email text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_email IS NULL OR p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'INVALID_EMAIL: a valid email address is required' USING ERRCODE = '22023';
  END IF;
END;
$$;

-- A player invites a helper (#719). Only a self-managed adult with a live
-- account may, and not one who acts for others (#834) or already has a
-- helper (#867). A pending invitation to the same mailbox is refreshed
-- instead of duplicated: new token, new relationship, expiry moved to 72
-- hours from now; sent_at stays the first send. p_token_hash is the SHA-256
-- (hex) of the emailed token, which is never stored.
CREATE FUNCTION create_helper_invitation(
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
  v_player_id  uuid;
  v_id         uuid;
BEGIN
  SELECT * INTO v_player
  FROM users
  WHERE id = p_player_user_id
  FOR NO KEY UPDATE;

  SELECT id INTO v_player_id FROM players WHERE user_id = p_player_user_id;

  IF v_player.id IS NULL
     OR v_player_id IS NULL
     OR v_player.deleted_at IS NOT NULL
     OR self_managed_minor(v_player_id) THEN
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

  PERFORM assert_email_shaped(v_email);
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
    WHERE g.dependent_player_id = v_player_id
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
    WHERE dependent_player_id = v_player_id
      AND status = 'active'
      AND authorisation_method = 'player_invite'
  ) THEN
    RAISE EXCEPTION 'PLAYER_HAS_HELPER: a player can have only one helper at a time'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE helper_invitations
  SET token_hash   = p_token_hash,
      relationship = p_relationship,
      expires_at   = v_expires_at
  WHERE player_user_id = p_player_user_id
    AND canonical_email(target_email) = canonical_email(v_email)
    AND status = 'pending'
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    INSERT INTO helper_invitations (
      player_user_id, target_email, relationship, token_hash, expires_at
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

REVOKE EXECUTE ON FUNCTION create_helper_invitation(uuid, text, guardianship_relationship, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION create_helper_invitation(uuid, text, guardianship_relationship, text) TO service_role;

-- The helper accepts with the emailed token. They must be signed in as the
-- invited mailbox (INVITATION_WRONG_ACCOUNT) and be an adult with a live
-- account (HELPER_NOT_ELIGIBLE). Inserts the guardianship, or reactivates an
-- earlier revoked or claimed row for the same pair, and records the Terms the
-- helper accepted for the player in terms_acceptances (basis authorised);
-- p_terms_version comes from legal.ts on the server. The cap of 10 active
-- guardianships per helper still applies. A second accept is refused
-- (INVITATION_CLOSED).
-- A player has one helper at a time (#867): the accept is refused while the
-- player has a different one (PLAYER_HAS_HELPER), and the invitation stays
-- open. It locks the helper's and the player's users rows in id order (as
-- enforce_helper_guardian_exclusive does), so two invitations accepted at
-- once for the same player can't both pass; uq_guardianships_one_active
-- catches anything that gets past it. A successful accept revokes the
-- player's other pending invitations.
CREATE FUNCTION accept_helper_invitation(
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
  v_player_id    uuid;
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
     OR canonical_email(v_helper.email) <> canonical_email(v_inv.target_email) THEN
    RAISE EXCEPTION 'INVITATION_WRONG_ACCOUNT: this invitation was sent to a different address'
      USING ERRCODE = '42501';
  END IF;

  IF v_helper.id = v_inv.player_user_id THEN
    RAISE EXCEPTION 'HELPER_SELF: you can''t be your own helper'
      USING ERRCODE = 'P0001';
  END IF;
  IF self_managed_minor((SELECT id FROM players WHERE user_id = v_helper.id)) THEN
    RAISE EXCEPTION 'HELPER_NOT_ELIGIBLE: a helper must hold their own account and be 18 or over'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM users WHERE id = v_inv.player_user_id;
  SELECT id INTO v_player_id FROM players WHERE user_id = v_inv.player_user_id;
  IF v_player.id IS NULL
     OR v_player.deleted_at IS NOT NULL
     OR v_player_id IS NULL THEN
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
    AND dependent_player_id = v_player_id
  FOR UPDATE;

  IF FOUND AND v_existing.status = 'active' THEN
    RAISE EXCEPTION 'HELPER_ALREADY_ACTIVE: you already help this player'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_player_id = v_player_id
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
        authorisation_method = 'player_invite'
    WHERE id = v_existing.id;
    v_guardianship := v_existing.id;
  ELSE
    INSERT INTO guardianships (
      guardian_user_id, dependent_player_id, relationship, basis, authorisation_method
    ) VALUES (
      v_helper.id, v_player_id, v_inv.relationship, 'authorised', 'player_invite'
    )
    RETURNING id INTO v_guardianship;
  END IF;

  INSERT INTO terms_acceptances (version, accepted_by, on_behalf, on_behalf_basis)
  VALUES (p_terms_version, v_helper.id, v_player_id, 'authorised')
  ON CONFLICT ON CONSTRAINT uq_terms_acceptances_version DO NOTHING;

  UPDATE helper_invitations
  SET status          = 'accepted',
      responded_at    = now(),
      guardianship_id = v_guardianship
  WHERE id = v_inv.id;

  UPDATE helper_invitations
  SET status     = 'revoked',
      revoked_at = now()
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

REVOKE EXECUTE ON FUNCTION accept_helper_invitation(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION accept_helper_invitation(text, uuid, text) TO service_role;

-- Anyone holding the token can say no, with or without an account; declining
-- grants nothing.
CREATE FUNCTION decline_helper_invitation(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_inv helper_invitations;
BEGIN
  SELECT * INTO v_inv
  FROM helper_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: no invitation for this link'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.status = 'declined' THEN
    RETURN jsonb_build_object('invitation_id', v_inv.id, 'already_declined', true);
  END IF;
  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status
      USING ERRCODE = 'P0001';
  END IF;
  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: this invitation expired at %', v_inv.expires_at
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE helper_invitations
  SET status = 'declined', responded_at = now()
  WHERE id = v_inv.id;

  RETURN jsonb_build_object('invitation_id', v_inv.id, 'already_declined', false);
END;
$$;

REVOKE EXECUTE ON FUNCTION decline_helper_invitation(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION decline_helper_invitation(text) TO service_role;

-- The player withdraws a pending invitation.
CREATE FUNCTION revoke_helper_invitation(
  p_player_user_id uuid,
  p_invitation_id  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_inv helper_invitations;
BEGIN
  SELECT * INTO v_inv
  FROM helper_invitations
  WHERE id = p_invitation_id
    AND player_user_id = p_player_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: invitation % not found', p_invitation_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.status = 'revoked' THEN
    RETURN jsonb_build_object('invitation_id', v_inv.id, 'already_revoked', true);
  END IF;
  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE helper_invitations
  SET status = 'revoked', revoked_at = now()
  WHERE id = v_inv.id;

  RETURN jsonb_build_object('invitation_id', v_inv.id, 'already_revoked', false);
END;
$$;

REVOKE EXECUTE ON FUNCTION revoke_helper_invitation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION revoke_helper_invitation(uuid, uuid) TO service_role;
