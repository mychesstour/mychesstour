-- =============================================================================
-- Claimed accounts are verified (#968).
--
-- Accepting an account claim proves the player's mailbox: the claim link was
-- emailed to it, and the auth user is created already confirmed. But
-- link_claimed_account never set users.verified_at / is_verified, so the login
-- gate treated the player as unverified, signed them out on their first
-- sign-in and emailed them a code.
--
-- link_claimed_account now stamps verified_at (and is_verified, until #958
-- drops that column) when it links the login. Nothing else changes.
-- Existing claimed accounts aren't backfilled: none exist outside test data.
-- =============================================================================

CREATE OR REPLACE FUNCTION link_claimed_account(
  p_auth_user_id       uuid,
  p_email              text,
  p_email_confirmed_at timestamptz,
  p_token_hash         text,
  p_terms_version      varchar(20)
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claim account_claims;
  v_user  users;
  v_dob   date;
BEGIN
  SELECT * INTO v_claim FROM account_claims WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_claim.status <> 'pending' OR v_claim.expires_at <= now() THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this handover link is no longer valid'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_UNVERIFIED: the account''s email must be verified'
      USING ERRCODE = 'P0001';
  END IF;
  IF canonical_email(p_email) IS DISTINCT FROM canonical_email(v_claim.email) THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: the account must use the address the link was sent to'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM guardianships
    WHERE guardian_user_id = v_claim.guardian_user_id
      AND dependent_user_id = v_claim.dependent_user_id
      AND status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_INVALID: the guardian who started this handover no longer acts for this player'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_user FROM users WHERE id = v_claim.dependent_user_id FOR UPDATE;
  IF v_user.account_type <> 'managed' OR v_user.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this record can''t be handed over any more'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT date_of_birth INTO v_dob FROM player_profiles WHERE user_id = v_user.id;
  IF v_dob IS NULL
     OR v_dob > ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold their own account'
      USING ERRCODE = 'P0001';
  END IF;

  IF email_registered(p_email) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN: an account already uses this email'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE users
    SET auth_user_id      = p_auth_user_id,
        email             = p_email,
        account_type      = 'self',
        contact_email     = NULL,
        terms_version     = p_terms_version,
        terms_accepted_at = CASE WHEN p_terms_version IS NULL THEN NULL ELSE now() END,
        is_verified       = true,
        verified_at       = now()
    WHERE id = v_user.id;

  UPDATE guardianships
    SET status = 'claimed'
    WHERE dependent_user_id = v_user.id
      AND status = 'active';

  UPDATE account_claims
    SET status = 'accepted', accepted_at = now(), auth_user_id = p_auth_user_id
    WHERE id = v_claim.id;

  RETURN v_user.id;
END;
$$;
