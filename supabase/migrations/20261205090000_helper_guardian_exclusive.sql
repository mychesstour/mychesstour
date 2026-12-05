-- =============================================================================
-- A player who acts for others can't have a helper, and the reverse (#834).
--
-- A helper acts for a player who needs help with their own account. Letting
-- that player also act for dependents, or help another player, would make the
-- helper the effective manager of people who never chose them. So nobody may
-- hold an active guardianship as a guardian (dependents, or players they help)
-- while an active helper guardianship (authorisation_method 'player_invite')
-- exists over their own account.
--
-- enforce_helper_guardian_exclusive (BEFORE INSERT OR UPDATE on guardianships)
-- is the guarantee. Whenever a guardianship becomes active, or its parties or
-- method change while active:
--   - a helper guardianship is refused if the player it is over already acts
--     for anyone (HELPER_HAS_DEPENDENTS). This is the accept step.
--   - any guardianship is refused if its guardian already has a helper
--     (GUARDIAN_HAS_HELPER). This covers create_dependent, re-adding a
--     dependent, and accepting a helper invitation for someone else.
-- A row naming the same user on both sides is left to the table's CHECK.
-- It locks both parties' users rows in id order first. create_dependent and
-- create_helper_invitation already lock the player's row, and
-- enforce_guardianship_limit locks the guardian's, so a dependent being added
-- and a helper being accepted for the same player can't both pass. The name
-- sorts before enforce_guardianship_limit, so this trigger takes the locks
-- before that one does and the order stays the same.
--
-- create_helper_invitation also refuses up front (HELPER_HAS_DEPENDENTS), so
-- the player isn't left with an invitation that can never be accepted.
--
-- Existing rows aren't checked. Find any pair that breaks the rule with:
--   SELECT h.dependent_user_id FROM guardianships h
--   JOIN guardianships g ON g.guardian_user_id = h.dependent_user_id
--   WHERE h.status = 'active' AND h.authorisation_method = 'player_invite'
--     AND g.status = 'active';
-- =============================================================================

CREATE FUNCTION public.enforce_helper_guardian_exclusive()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status <> 'active' OR NEW.guardian_user_id = NEW.dependent_user_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'active'
     AND OLD.guardian_user_id = NEW.guardian_user_id
     AND OLD.dependent_user_id = NEW.dependent_user_id
     AND OLD.authorisation_method IS NOT DISTINCT FROM NEW.authorisation_method THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM users
  WHERE id IN (NEW.guardian_user_id, NEW.dependent_user_id)
  ORDER BY id
  FOR NO KEY UPDATE;

  IF NEW.authorisation_method = 'player_invite' AND EXISTS (
    SELECT 1
    FROM guardianships
    WHERE guardian_user_id = NEW.dependent_user_id
      AND status = 'active'
      AND id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'HELPER_HAS_DEPENDENTS: a player who acts for others can''t appoint a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_user_id = NEW.guardian_user_id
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

CREATE TRIGGER enforce_helper_guardian_exclusive
  BEFORE INSERT OR UPDATE OF status, guardian_user_id, dependent_user_id, authorisation_method
  ON public.guardianships
  FOR EACH ROW EXECUTE FUNCTION public.enforce_helper_guardian_exclusive();

REVOKE EXECUTE ON FUNCTION public.enforce_helper_guardian_exclusive() FROM PUBLIC, anon, authenticated;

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
