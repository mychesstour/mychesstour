-- =============================================================================
-- organization_invitations: functions (#1100)
-- =============================================================================

-- An organization offers a role to an address, or refreshes the pending
-- invitation to that mailbox: new token, role and inviter, expiry moved to 30
-- days from now; sent_at stays the first send. Owner is never offered by
-- invitation. Refuses with:
--   INVITATION_FORBIDDEN       (42501) the inviter lacks staff.invite
--   INVITATION_ORG_UNAVAILABLE (P0001) the organization isn't approved
--   INVITATION_INVALID_ROLE    (22023) not an organization role, or owner
--   INVITATION_ALREADY_MEMBER  (23505) that mailbox is already staff
CREATE FUNCTION create_organization_invitation(
  p_org_id     uuid,
  p_email      text,
  p_role       text,
  p_invited_by uuid,
  p_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email   text := lower(btrim(p_email));
  v_role_id smallint;
  v_id      uuid;
  v_sent    timestamptz;
  v_expires timestamptz;
  v_resent  boolean;
BEGIN
  PERFORM assert_org_permission(p_invited_by, p_org_id, 'staff.invite', 'INVITATION_FORBIDDEN');
  IF NOT EXISTS (
    SELECT 1 FROM organizations
     WHERE id = p_org_id AND approved_at IS NOT NULL AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ORG_UNAVAILABLE: organization % is not approved', p_org_id
      USING ERRCODE = 'P0001';
  END IF;
  PERFORM assert_email_shaped(v_email);

  SELECT id INTO v_role_id FROM roles
   WHERE name = p_role AND scope = 'organization' AND name <> 'owner';
  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'INVITATION_INVALID_ROLE: % cannot be offered by invitation', p_role
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM organization_staff s
      JOIN users u ON u.id = s.user_id
     WHERE s.organization_id = p_org_id
       AND u.email_canonical = canonical_email(v_email)
       AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_MEMBER: % is already staff', v_email
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO organization_invitations AS i
    (organization_id, email, role_id, token_hash, invited_by, expires_at)
  VALUES
    (p_org_id, v_email, v_role_id, p_token_hash, p_invited_by, now() + interval '30 days')
  ON CONFLICT (organization_id, canonical_email(email)) WHERE status = 'pending'
  DO UPDATE SET
    role_id    = EXCLUDED.role_id,
    token_hash = EXCLUDED.token_hash,
    invited_by = EXCLUDED.invited_by,
    expires_at = EXCLUDED.expires_at
  -- xmax is non-zero on the row an ON CONFLICT update rewrote, zero on a
  -- fresh insert.
  RETURNING i.id, i.sent_at, i.expires_at, (i.xmax <> 0)
    INTO v_id, v_sent, v_expires, v_resent;

  RETURN jsonb_build_object(
    'id',         v_id,
    'email',      v_email,
    'role',       p_role,
    'sent_at',    v_sent,
    'expires_at', v_expires,
    'resent',     v_resent
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION create_organization_invitation(uuid, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION create_organization_invitation(uuid, text, text, uuid, text) TO service_role;

-- The invitee accepts, signed in as the invited mailbox: they join the
-- organization in the offered role. Accepting twice is a no-op.
CREATE FUNCTION accept_organization_invitation_by_id(p_invitation_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv    organization_invitations;
  v_email  text;
  v_joined boolean;
BEGIN
  SELECT * INTO v_inv FROM organization_invitations
   WHERE id = p_invitation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: invitation % not found', p_invitation_id
      USING ERRCODE = 'P0002';
  END IF;

  SELECT email INTO v_email FROM users WHERE id = p_user_id AND deleted_at IS NULL;
  IF v_email IS NULL OR canonical_email(v_email) <> canonical_email(v_inv.email) THEN
    RAISE EXCEPTION 'INVITATION_WRONG_ACCOUNT: this invitation was sent to a different address'
      USING ERRCODE = '42501';
  END IF;

  IF v_inv.status = 'accepted' THEN
    RETURN jsonb_build_object(
      'invitation_id',    v_inv.id,
      'organization_id',  v_inv.organization_id,
      'already_accepted', true
    );
  END IF;
  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status USING ERRCODE = 'P0001';
  END IF;
  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: this invitation expired at %', v_inv.expires_at
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM organizations
     WHERE id = v_inv.organization_id AND approved_at IS NOT NULL AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ORG_UNAVAILABLE: the organization is no longer available'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO organization_staff (organization_id, user_id, role_id)
  VALUES (v_inv.organization_id, p_user_id, v_inv.role_id)
  ON CONFLICT (organization_id, user_id) DO NOTHING;
  v_joined := FOUND;

  UPDATE organization_invitations
     SET status = 'accepted', responded_at = now()
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id',    v_inv.id,
    'organization_id',  v_inv.organization_id,
    'already_accepted', false,
    'already_member',   NOT v_joined
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION accept_organization_invitation_by_id(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION accept_organization_invitation_by_id(uuid, uuid) TO service_role;

-- Accepting from the emailed link: the token finds the invitation, and
-- accept_organization_invitation_by_id does the rest (including the address
-- check).
CREATE FUNCTION accept_organization_invitation(
  p_token_hash text,
  p_user_id    uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id FROM organization_invitations WHERE token_hash = p_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: no invitation for this link' USING ERRCODE = 'P0002';
  END IF;
  RETURN accept_organization_invitation_by_id(v_id, p_user_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION accept_organization_invitation(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION accept_organization_invitation(text, uuid) TO service_role;

-- The invitee declines. From their own list p_require_invitee is true and the
-- signed-in mailbox must match; from the emailed link the token is the proof.
-- p_user_id is kept for that check; who declined isn't recorded.
CREATE FUNCTION decline_organization_invitation_by_id(
  p_invitation_id   uuid,
  p_user_id         uuid,
  p_require_invitee boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv   organization_invitations;
  v_email text;
BEGIN
  SELECT * INTO v_inv FROM organization_invitations
   WHERE id = p_invitation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: invitation % not found', p_invitation_id
      USING ERRCODE = 'P0002';
  END IF;

  IF p_require_invitee THEN
    SELECT email INTO v_email FROM users WHERE id = p_user_id AND deleted_at IS NULL;
    IF v_email IS NULL OR canonical_email(v_email) <> canonical_email(v_inv.email) THEN
      RAISE EXCEPTION 'INVITATION_WRONG_ACCOUNT: this invitation was sent to a different address'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_inv.status = 'declined' THEN
    RETURN jsonb_build_object(
      'invitation_id',    v_inv.id,
      'organization_id',  v_inv.organization_id,
      'already_declined', true
    );
  END IF;
  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status USING ERRCODE = 'P0001';
  END IF;
  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: this invitation expired at %', v_inv.expires_at
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE organization_invitations
     SET status = 'declined', responded_at = now()
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id',    v_inv.id,
    'organization_id',  v_inv.organization_id,
    'already_declined', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION decline_organization_invitation_by_id(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION decline_organization_invitation_by_id(uuid, uuid, boolean) TO service_role;

-- Declining from the emailed link: the token is the proof, so no address
-- check.
CREATE FUNCTION decline_organization_invitation(
  p_token_hash text,
  p_user_id    uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id FROM organization_invitations WHERE token_hash = p_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: no invitation for this link' USING ERRCODE = 'P0002';
  END IF;
  RETURN decline_organization_invitation_by_id(v_id, p_user_id, false);
END;
$$;

REVOKE EXECUTE ON FUNCTION decline_organization_invitation(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION decline_organization_invitation(text, uuid) TO service_role;

-- The organization withdraws a pending invitation (staff.invite).
CREATE FUNCTION revoke_organization_invitation(p_invitation_id uuid, p_org_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv organization_invitations;
BEGIN
  SELECT * INTO v_inv FROM organization_invitations
   WHERE id = p_invitation_id AND organization_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: invitation % not found', p_invitation_id
      USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, p_org_id, 'staff.invite', 'INVITATION_FORBIDDEN');
  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status USING ERRCODE = 'P0001';
  END IF;

  UPDATE organization_invitations
     SET status = 'revoked', revoked_at = now(), revoked_by = p_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object('id', v_inv.id, 'email', v_inv.email);
END;
$$;

REVOKE EXECUTE ON FUNCTION revoke_organization_invitation(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION revoke_organization_invitation(uuid, uuid, uuid) TO service_role;

-- Pending, unexpired invitations sent to any address that reaches the user's
-- mailbox (#961).
CREATE FUNCTION pending_organization_invitations_for_user(p_user_id uuid)
RETURNS SETOF organization_invitations
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT i.*
    FROM organization_invitations i
   WHERE i.status = 'pending'
     AND i.expires_at > now()
     AND canonical_email(i.email) = (
       SELECT u.email_canonical FROM users u
        WHERE u.id = p_user_id AND u.deleted_at IS NULL
     );
$$;

REVOKE EXECUTE ON FUNCTION pending_organization_invitations_for_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pending_organization_invitations_for_user(uuid) TO service_role;
