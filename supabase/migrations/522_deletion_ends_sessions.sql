-- =============================================================================
-- 522 — Starting a deletion signs the user out; coming back is noted (#1051)
--
-- Signing in within 30 days cancels an account deletion (519). Two things were
-- missing:
--
--   - A session from before the deletion kept working. Starting a deletion now
--     deletes the user's sessions, and their refresh tokens go by cascade, so
--     the only way back is a new sign-in. An access token already handed out
--     still works until it runs out, an hour at most.
--   - The user wasn't told. deletion_cancelled_at is set by the sign-in that
--     cancelled the deletion, and the site shows a notice until the user closes
--     it, which clears the column.
--
-- Refreshing a session doesn't cancel a deletion: Supabase Auth writes
-- last_sign_in_at only when it creates a session (IssueRefreshToken), not when
-- it refreshes one (RefreshTokenGrant).
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE users
  ADD COLUMN deletion_cancelled_at timestamptz,
  ADD CONSTRAINT chk_users_deletion_cancelled_is_live
    CHECK (deletion_cancelled_at IS NULL OR deleted_at IS NULL);

-- As in 519, and it ends the user's sessions. SECURITY DEFINER because only
-- postgres may write to auth.sessions.
CREATE OR REPLACE FUNCTION start_account_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_blocker text := account_deletion_blocker(NEW.id);
BEGIN
  IF v_blocker IS NOT NULL THEN
    RAISE EXCEPTION '%: settle this before the account is deleted', v_blocker
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE organizations
     SET deleted_at = now()
   WHERE created_by = NEW.id
     AND approved_at IS NULL
     AND deleted_at IS NULL;

  DELETE FROM auth.sessions WHERE user_id = NEW.id;

  NEW.deletion_cancelled_at := NULL;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION start_account_deletion() FROM PUBLIC, anon, authenticated;

-- As in 519, and it notes when the deletion was cancelled.
CREATE OR REPLACE FUNCTION reactivate_account_on_sign_in()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.last_sign_in_at IS NOT NULL
     AND NEW.last_sign_in_at IS DISTINCT FROM OLD.last_sign_in_at THEN
    UPDATE users
       SET deleted_at = NULL,
           deletion_cancelled_at = now()
     WHERE id = NEW.id
       AND deleted_at IS NOT NULL
       AND closed_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION reactivate_account_on_sign_in() FROM PUBLIC, anon, authenticated;
