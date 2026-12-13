-- =============================================================================
-- Keep invitation created_at fixed and match addresses by mailbox (#961, from
-- the #861 review).
--
-- Resending rewrote created_at. create_helper_invitation and
-- create_organization_invitation set created_at = now() on a resend, so the
-- column really meant "last sent". Both tables get last_sent_at; a resend sets
-- it and expires_at (which runs from it) and leaves created_at alone. Existing
-- rows start with last_sent_at = created_at: a row already resent lost its
-- first-sent time, which can't be recovered.
--
-- Organization invitations matched addresses with lower(), while helper
-- invitations and account claims use canonical_email(), which treats addresses
-- that reach the same mailbox as one. An invitation sent to the dotted form of
-- a Gmail address never reached the account that signed up without the dots.
-- Accepting and declining, the "already a member" check, and the new
-- pending_organization_invitations_for_user lookup (behind "my invitations")
-- now compare canonical_email(). idx_organization_invitations_pending_canonical
-- serves the lookup, which had no index.
-- =============================================================================

-- ---- last_sent_at -----------------------------------------------------------

ALTER TABLE helper_invitations ADD COLUMN last_sent_at timestamptz;
UPDATE helper_invitations SET last_sent_at = created_at;
ALTER TABLE helper_invitations
  ALTER COLUMN last_sent_at SET DEFAULT now(),
  ALTER COLUMN last_sent_at SET NOT NULL,
  ADD CONSTRAINT chk_helper_invitation_sent_after_created
    CHECK (last_sent_at >= created_at);

ALTER TABLE organization_invitations ADD COLUMN last_sent_at timestamptz;
UPDATE organization_invitations SET last_sent_at = created_at;
ALTER TABLE organization_invitations
  ALTER COLUMN last_sent_at SET DEFAULT now(),
  ALTER COLUMN last_sent_at SET NOT NULL,
  ADD CONSTRAINT chk_invitation_sent_after_created
    CHECK (last_sent_at >= created_at);

CREATE OR REPLACE FUNCTION create_helper_invitation(p_player_user_id uuid, p_email text, p_relationship guardianship_relationship, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
      last_sent_at = now(),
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
$function$;

CREATE OR REPLACE FUNCTION create_organization_invitation(p_org_id uuid, p_email text, p_role text, p_invited_by uuid, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_email   text := lower(btrim(p_email));
  v_role_id integer;
  v_id      uuid;
  v_created timestamptz;
  v_last_sent timestamptz;
  v_expires timestamptz;
  v_resent  boolean;
BEGIN
  IF NOT has_org_permission_for_user(p_invited_by, p_org_id, 'org.invite') THEN
    RAISE EXCEPTION 'INVITATION_FORBIDDEN: org.invite is required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM organizations
     WHERE id = p_org_id AND approval_status = 'approved' AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ORG_UNAVAILABLE: organization % is not approved', p_org_id
      USING ERRCODE = 'P0001';
  END IF;
  -- Owner is never offered by invitation.
  SELECT id INTO v_role_id FROM roles
   WHERE name = p_role AND scope = 'organization' AND name IN ('admin', 'member');
  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'INVITATION_INVALID_ROLE: % cannot be offered by invitation', p_role
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM organization_memberships m
      JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = p_org_id
       AND u.email_canonical = canonical_email(v_email)
       AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_MEMBER: % is already a member', v_email
      USING ERRCODE = '23505';
  END IF;
  INSERT INTO organization_invitations AS i
    (organization_id, email, role_id, token_hash, invited_by, expires_at)
  VALUES
    (p_org_id, v_email, v_role_id, p_token_hash, p_invited_by, now() + interval '30 days')
  ON CONFLICT (organization_id, email) WHERE status = 'pending'
  DO UPDATE SET
    role_id    = EXCLUDED.role_id,
    token_hash = EXCLUDED.token_hash,
    invited_by = EXCLUDED.invited_by,
    last_sent_at = now(),
    expires_at   = EXCLUDED.expires_at
  -- xmax is non-zero on the row an ON CONFLICT update rewrote, zero on a fresh insert.
  RETURNING i.id, i.created_at, i.last_sent_at, i.expires_at, (i.xmax <> 0)
    INTO v_id, v_created, v_last_sent, v_expires, v_resent;
  RETURN jsonb_build_object(
    'id',         v_id,
    'email',      v_email,
    'role',       p_role,
    'created_at',   v_created,
    'last_sent_at', v_last_sent,
    'expires_at', v_expires,
    'resent',     v_resent
  );
END;
$function$;

-- ---- mailbox matching -------------------------------------------------------

CREATE OR REPLACE FUNCTION accept_organization_invitation_by_id(p_invitation_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
     WHERE id = v_inv.organization_id AND approval_status = 'approved' AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'INVITATION_ORG_UNAVAILABLE: the organization is no longer available'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO organization_memberships (organization_id, user_id, role_id)
  VALUES (v_inv.organization_id, p_user_id, v_inv.role_id)
  ON CONFLICT (organization_id, user_id) DO NOTHING;
  v_joined := FOUND;

  UPDATE organization_invitations
     SET status = 'accepted', responded_at = now(), responded_by = p_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id',    v_inv.id,
    'organization_id',  v_inv.organization_id,
    'already_accepted', false,
    'already_member',   NOT v_joined
  );
END;
$function$;

CREATE OR REPLACE FUNCTION decline_organization_invitation_by_id(p_invitation_id uuid, p_user_id uuid, p_require_invitee boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
     SET status = 'declined', responded_at = now(), responded_by = p_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id',    v_inv.id,
    'organization_id',  v_inv.organization_id,
    'already_declined', false
  );
END;
$function$;

CREATE INDEX idx_organization_invitations_pending_canonical
  ON organization_invitations (canonical_email(email))
  WHERE status = 'pending';

CREATE OR REPLACE FUNCTION pending_organization_invitations_for_user(p_user_id uuid)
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

REVOKE EXECUTE ON FUNCTION pending_organization_invitations_for_user(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pending_organization_invitations_for_user(uuid) TO service_role;
