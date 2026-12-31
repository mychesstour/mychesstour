-- =============================================================================
-- 527 — Tell admins and the player about a profile claim (#1263)
--
-- A claim is stored in profile_claim_requests only when the details match an
-- old record (518), and the form answers the same either way, so it can't be
-- used to find out whether a person has a record here. Showing a player that
-- their request was sent must not give that away either:
--
--   - users.profile_claim_requested_at records every request, matching or not.
--     The settings page shows that date and nothing else.
--   - Players could read their own profile_claim_requests rows through the API,
--     which showed a match. No page needs it, so the policy is dropped.
--
-- request_profile_claim now returns the request it added, or NULL, so the
-- server can email the admins once. The server never passes that on.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE users ADD COLUMN profile_claim_requested_at timestamptz;

DROP POLICY "Users can view own profile claim requests" ON profile_claim_requests;

-- As in 518, and it records when the player asked and returns the new request.
-- Asking again while one is pending adds nothing and returns NULL.
DROP FUNCTION request_profile_claim(uuid, text, text, id_type, text);
CREATE FUNCTION request_profile_claim(
  p_user_id    uuid,
  p_first_name text,
  p_last_name  text,
  p_id_type    id_type,
  p_id_hash    text
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_request_id uuid;
BEGIN
  UPDATE users
     SET profile_claim_requested_at = now()
   WHERE id = p_user_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: only a live account can claim a profile'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO profile_claim_requests (player_id, user_id)
  SELECT p.id, p_user_id
  FROM players p
  JOIN player_details d ON d.player_id = p.id
  WHERE d.id_type = p_id_type
    AND d.id_hash = p_id_hash
    AND p.user_id IS NULL
    AND eighteenth_birthday(d.date_of_birth) <= current_date
    AND lower(regexp_replace(p.first_name || p.last_name, '\s', '', 'g'))
        = lower(regexp_replace(p_first_name || p_last_name, '\s', '', 'g'))
    AND NOT EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.dependent_player_id = p.id AND g.status = 'active'
    )
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_request_id;

  RETURN v_request_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION request_profile_claim(uuid, text, text, id_type, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION request_profile_claim(uuid, text, text, id_type, text) TO service_role;

-- A review ends the wait: the player has been emailed the decision, so the
-- date goes. It goes whatever else they asked for, because keeping it only
-- while another request is pending would show that one matched.
CREATE FUNCTION clear_profile_claim_requested_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE users SET profile_claim_requested_at = NULL WHERE id = NEW.user_id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION clear_profile_claim_requested_at() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER clear_profile_claim_requested_at
  AFTER UPDATE OF status ON profile_claim_requests
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status <> 'pending')
  EXECUTE FUNCTION clear_profile_claim_requested_at();

-- As in 519, and a closed account keeps no claim date.
CREATE OR REPLACE FUNCTION purge_account(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user    users;
  v_blocker text;
  v_result  text;
BEGIN
  SELECT * INTO v_user FROM users WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_user.deleted_at IS NULL
     OR v_user.deleted_at > now() - interval '30 days' THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_DUE: the account is live, gone, or not yet due'
      USING ERRCODE = 'P0001';
  END IF;

  v_blocker := account_deletion_blocker(p_user_id);
  IF v_blocker IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_IN_FLIGHT: %', v_blocker USING ERRCODE = 'P0001';
  END IF;

  UPDATE checkout_attempts
     SET payer_user_id = NULL
   WHERE payer_user_id = p_user_id
     AND (status <> 'paid' OR total_gross_cents = 0);

  -- Invitations hold an address, not a key to the account.
  DELETE FROM organization_invitations
  WHERE canonical_email(email) = v_user.email_canonical;
  DELETE FROM helper_invitations
  WHERE canonical_email(target_email) = v_user.email_canonical;

  IF EXISTS (SELECT 1 FROM checkout_attempts WHERE payer_user_id = p_user_id) THEN
    v_result := 'closed';
    IF v_user.closed_at IS NULL THEN
      DELETE FROM players                WHERE user_id = p_user_id;
      DELETE FROM guardianships          WHERE guardian_user_id = p_user_id;
      DELETE FROM account_handover       WHERE p_user_id IN (guardian_user_id, auth_user_id);
      DELETE FROM helper_invitations     WHERE player_user_id = p_user_id;
      DELETE FROM profile_claim_requests WHERE user_id = p_user_id;
      DELETE FROM organization_staff     WHERE user_id = p_user_id;
      UPDATE bug_reports SET user_id = NULL WHERE user_id = p_user_id;
      UPDATE users
         SET email       = 'closed-' || id || '@account.invalid',
             locale      = DEFAULT,
             verified_at = NULL,
             closed_at   = now(),
             profile_claim_requested_at = NULL
       WHERE id = p_user_id;
    END IF;
  ELSE
    v_result := 'deleted';
    DELETE FROM auth.users WHERE id = p_user_id;
  END IF;

  PERFORM purge_account_audit_logs(p_user_id);
  RETURN v_result;
END;
$$;
