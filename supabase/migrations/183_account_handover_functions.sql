-- =============================================================================
-- account_handover: functions (#1090)
-- Server-only, called by the accept route with the service role.
-- =============================================================================

-- The player accepts a handover: their record moves onto the login the route
-- has just made for them, in one transaction. All of it happens or none does:
--   - the player row and details that signup made for the login are deleted,
--     and the dependent's row takes the login;
--   - the login is verified (the emailed link proved the mailbox);
--   - the dependent's contact address is cleared (only a player with no
--     account has one);
--   - the guardianship becomes claimed and the handover accepted;
--   - the Terms the player accepted are recorded; p_terms_version comes from
--     legal.ts on the server.
--
-- The emailed token is the authority, so the function checks again, under
-- lock, what the route checked before making the login: the handover is
-- pending and unexpired and its guardian still acts for the player
-- (CLAIM_INVALID), the login reaches the invited mailbox
-- (CLAIM_EMAIL_MISMATCH), and the player is 18 or over (UNDER_18).
--
-- Making the login is a Supabase Auth call, outside this transaction. When
-- this function refuses, the route deletes the login. It must not do that
-- when the reply was lost: the handover may have gone through, and deleting
-- the login would then delete the player's own record with it
-- (players.user_id cascades). So a repeat for the same login is a no-op that
-- returns the player again, and the route repeats the call to find out.
CREATE FUNCTION accept_account_handover(
  p_token_hash    text,
  p_auth_user_id  uuid,
  p_terms_version text
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_handover     account_handover;
  v_player       players;
  v_guardianship uuid;
BEGIN
  SELECT * INTO v_handover
  FROM account_handover
  WHERE token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_INVALID: no handover for this link'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_handover.status = 'accepted' AND v_handover.auth_user_id = p_auth_user_id THEN
    RETURN v_handover.dependent_player_id;
  END IF;
  IF v_handover.status <> 'pending' THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this handover was %', v_handover.status
      USING ERRCODE = 'P0001';
  END IF;
  IF v_handover.expires_at <= now() THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this handover expired at %', v_handover.expires_at
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM users u
    WHERE u.id = p_auth_user_id
      AND u.deleted_at IS NULL
      AND u.email_canonical = canonical_email(v_handover.target_email)
  ) THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: this handover was sent to a different address'
      USING ERRCODE = '42501';
  END IF;

  IF coalesce(btrim(p_terms_version), '') = '' THEN
    RAISE EXCEPTION 'TERMS_REQUIRED: the player must accept the Terms'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player
  FROM players
  WHERE id = v_handover.dependent_player_id
  FOR UPDATE;
  IF v_player.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_INVALID: the record already has an account'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT id INTO v_guardianship
  FROM guardianships
  WHERE dependent_player_id = v_player.id
    AND guardian_user_id = v_handover.guardian_user_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_INVALID: the guardian no longer acts for this player'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM player_details d
    WHERE d.player_id = v_player.id
      AND eighteenth_birthday(d.date_of_birth) <= current_date
  ) THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold an account'
      USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM players WHERE user_id = p_auth_user_id;

  UPDATE player_details
     SET contact_email = NULL
   WHERE player_id = v_player.id
     AND contact_email IS NOT NULL;

  UPDATE players SET user_id = p_auth_user_id WHERE id = v_player.id;
  UPDATE users SET verified_at = now() WHERE id = p_auth_user_id;
  UPDATE guardianships SET status = 'claimed' WHERE id = v_guardianship;

  UPDATE account_handover
     SET status       = 'accepted',
         responded_at = now(),
         auth_user_id = p_auth_user_id
   WHERE id = v_handover.id;

  INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
  VALUES (p_terms_version, p_auth_user_id, v_player.id);

  RETURN v_player.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION accept_account_handover(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION accept_account_handover(text, uuid, text) TO service_role;
