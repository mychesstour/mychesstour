-- =============================================================================
-- organization_invitations: functions (#1100)
-- anonymise_user_audit_logs is here rather than with audit_logs (#1093): it
-- reads this table's snapshots.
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

-- Account deletion: audit-log anonymisation (#503). Deleting an account
-- doesn't reach audit_logs: every write to the account's rows left a full
-- snapshot behind. /privacy promises personal data is gone within 30 days of
-- a deletion request, so the deletion ends by calling this, LAST, in the same
-- transaction as the delete (the delete itself writes a full snapshot).
--   1. In the account's own audit rows (users, players, player_details,
--      oku_verifications), and in the rows of guardianships, helper
--      invitations, account handovers, profile claim requests and
--      organization invitations the person was part of, every snapshot key
--      except an allowlist of ids, states and timestamps becomes
--      '[anonymised]'. An allowlist, so a column added later is anonymised
--      by default. The rows stay, so WHEN things changed survives.
--   2. Rows the person authored (changed_by) lose the reference, except
--      financial records, which the 7-year obligation keeps; their snapshots
--      hold ids and amounts, not profile data.
-- p_user_id is a deleted account, or a deleted player with no account (a
-- dependent): the ids never collide, so one argument serves both. It refuses
-- a live account or player, so it can't strip a live history by mistake.
-- Re-running it is safe; a second call reports zero rows.
CREATE FUNCTION anonymise_user_audit_logs(p_user_id uuid)
RETURNS TABLE (snapshots_anonymised integer, changed_by_cleared integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_keep_users          constant text[] := ARRAY[
    'id', 'locale', 'verified_at', 'created_at', 'updated_at', 'deleted_at'
  ];
  c_keep_players        constant text[] := ARRAY['id', 'user_id', 'created_at', 'updated_at'];
  c_keep_player_details constant text[] := ARRAY['player_id', 'updated_at'];
  c_keep_oku            constant text[] := ARRAY[
    'player_id', 'status', 'submitted_at', 'reviewed_by', 'reviewed_at'
  ];
  -- Guardianship tables (#965): ids, states and times survive. What goes is
  -- the address, the token hash, and what the link says about the person:
  -- relationship, basis and authorisation method.
  c_keep_guardianships  constant text[] := ARRAY[
    'id', 'guardian_user_id', 'dependent_player_id', 'status', 'created_at', 'revoked_at'
  ];
  c_keep_handover       constant text[] := ARRAY[
    'id', 'dependent_player_id', 'guardian_user_id', 'status', 'sent_at', 'expires_at',
    'responded_at', 'revoked_at', 'auth_user_id'
  ];
  c_keep_helper_invites constant text[] := ARRAY[
    'id', 'player_user_id', 'status', 'sent_at', 'expires_at', 'responded_at',
    'revoked_at', 'guardianship_id'
  ];
  c_keep_claims         constant text[] := ARRAY[
    'id', 'player_id', 'user_id', 'status', 'reviewed_by', 'reviewed_at', 'created_at'
  ];
  -- The address is what identifies the invitee; token_hash is already masked
  -- and goes too.
  c_keep_invitations    constant text[] := ARRAY[
    'id', 'organization_id', 'role_id', 'status', 'invited_by', 'sent_at', 'expires_at',
    'responded_at', 'revoked_by', 'revoked_at'
  ];
  c_financial           constant text[] := ARRAY[
    'checkout_attempts', 'payments', 'refunds', 'chargebacks', 'registrations',
    'payouts', 'early_payout_requests', 'tournament_prizes'
  ];
  v_rows      integer;
  v_emails    text[];
  v_mailboxes text[];
  v_players   text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM players WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users or players row, or set deleted_at, before anonymising its audit history.';
  END IF;

  -- Every address the account has had, while the users snapshots still say.
  SELECT array_agg(DISTINCT lower(e.email)) INTO v_emails
  FROM (
    SELECT a.old_data ->> 'email' AS email
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT a.new_data ->> 'email'
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT u.email FROM users u WHERE u.id = p_user_id
  ) e
  WHERE e.email IS NOT NULL AND e.email <> '[anonymised]';
  SELECT array_agg(DISTINCT canonical_email(e)) INTO v_mailboxes FROM unnest(v_emails) AS e;

  -- The player rows the account held, found through the snapshots: the row
  -- itself is gone with the account. For a dependent, the player is
  -- p_user_id itself.
  SELECT COALESCE(array_agg(DISTINCT a.record_id), '{}') INTO v_players
  FROM audit_logs a
  WHERE a.table_name = 'players'
    AND (   a.record_id = p_user_id::text
         OR p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id'));

  WITH k(table_name, keep) AS (
    VALUES ('users',             c_keep_users),
           ('players',           c_keep_players),
           ('player_details',    c_keep_player_details),
           ('oku_verifications', c_keep_oku)
  )
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM k
  WHERE a.table_name = k.table_name
    AND (   (a.table_name = 'users' AND a.record_id = p_user_id::text)
         OR (a.table_name <> 'users' AND a.record_id = ANY (v_players)))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS snapshots_anonymised = ROW_COUNT;

  -- Guardianships and handovers they were either side of.
  WITH k(table_name, keep) AS (
    VALUES ('guardianships',    c_keep_guardianships),
           ('account_handover', c_keep_handover)
  )
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM k
  WHERE a.table_name = k.table_name
    AND (   COALESCE(a.new_data, a.old_data) ->> 'guardian_user_id' = p_user_id::text
         OR COALESCE(a.new_data, a.old_data) ->> 'dependent_player_id' = ANY (v_players)
         OR COALESCE(a.new_data, a.old_data) ->> 'auth_user_id' = p_user_id::text)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_rows;

  -- Helper invitations they sent, or that reached their mailbox.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_helper_invites),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_helper_invites)
  WHERE a.table_name = 'helper_invitations'
    AND (   COALESCE(a.new_data, a.old_data) ->> 'player_user_id' = p_user_id::text
         OR canonical_email(COALESCE(a.new_data, a.old_data) ->> 'target_email') = ANY (v_mailboxes))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_helper_invites)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_helper_invites));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_rows;

  -- Profile claims they made, or about the player rows they held.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_claims),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_claims)
  WHERE a.table_name = 'profile_claim_requests'
    AND (   COALESCE(a.new_data, a.old_data) ->> 'user_id' = p_user_id::text
         OR COALESCE(a.new_data, a.old_data) ->> 'player_id' = ANY (v_players))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_claims)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_claims));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_rows;

  -- Organization invitations addressed to them, found by mailbox.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_invitations),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_invitations)
  WHERE a.table_name = 'organization_invitations'
    AND canonical_email(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_mailboxes)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_invitations)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_invitations));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_rows;

  UPDATE audit_logs
  SET changed_by = NULL
  WHERE changed_by = p_user_id
    AND table_name <> ALL (c_financial);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION anonymise_user_audit_logs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION anonymise_user_audit_logs(uuid) TO service_role;
