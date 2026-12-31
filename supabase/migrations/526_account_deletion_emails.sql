-- =============================================================================
-- 526 — Email the user when their account deletion starts or is cancelled (#1052)
--
-- Support starts a deletion in SQL (docs/wiki/account-deletion.md), and signing
-- in cancels one from a trigger on auth.users (519), so the app sees neither
-- happen. Both now leave a row in account_deletion_emails. The app takes the
-- row and sends the email: right after a sign-in, or in an hourly job
-- (/api/v1/cron/account-emails).
--
-- One row per user, holding the latest step: someone who signs in before the
-- first email went out only hears that the deletion was cancelled. The third
-- email, once the account is gone, is sent by the purge itself, because the
-- address is deleted with the account.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

CREATE TYPE account_deletion_step AS ENUM ('requested', 'cancelled');

CREATE TABLE account_deletion_emails (
  user_id             uuid                  NOT NULL,
  step                account_deletion_step NOT NULL,
  helper_access_ended boolean               NOT NULL DEFAULT false,
  created_at          timestamptz           NOT NULL DEFAULT now(),

  CONSTRAINT account_deletion_emails_pkey PRIMARY KEY (user_id),
  CONSTRAINT account_deletion_emails_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_account_deletion_emails_helper_on_request
    CHECK (step = 'requested' OR NOT helper_access_ended)
);

-- Only the server reads it, through the function below: RLS with no policies,
-- so clients see nothing.
ALTER TABLE account_deletion_emails ENABLE ROW LEVEL SECURITY;

-- As in 522, and it queues the email. end_guardianships_on_deletion runs before
-- this trigger (they fire in name order) and stamps the access it ends with
-- this transaction's now().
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

  INSERT INTO account_deletion_emails (user_id, step, helper_access_ended)
  VALUES (NEW.id, 'requested', EXISTS (
    SELECT 1
    FROM guardianships g
    JOIN players p ON p.id = g.dependent_player_id
    WHERE p.user_id = NEW.id AND g.status = 'revoked' AND g.revoked_at = now()))
  ON CONFLICT (user_id) DO UPDATE
    SET step = EXCLUDED.step,
        helper_access_ended = EXCLUDED.helper_access_ended,
        created_at = EXCLUDED.created_at;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION start_account_deletion() FROM PUBLIC, anon, authenticated;

-- As in 519, and it queues the email.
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
       SET deleted_at = NULL
     WHERE id = NEW.id
       AND deleted_at IS NOT NULL
       AND closed_at IS NULL;

    IF FOUND THEN
      INSERT INTO account_deletion_emails (user_id, step)
      VALUES (NEW.id, 'cancelled')
      ON CONFLICT (user_id) DO UPDATE
        SET step = EXCLUDED.step,
            helper_access_ended = EXCLUDED.helper_access_ended,
            created_at = EXCLUDED.created_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION reactivate_account_on_sign_in() FROM PUBLIC, anon, authenticated;

-- Takes the emails waiting, oldest first, or only p_user_id's. Taking one
-- deletes its row, so two callers never both send it. kept_until is the end of
-- the 30 days in accounts_due_for_purge (519).
--
-- A 'requested' row whose deletion has since been undone by hand is dropped
-- without being returned.
CREATE FUNCTION claim_account_deletion_emails(p_limit integer, p_user_id uuid DEFAULT NULL)
RETURNS TABLE (
  user_id             uuid,
  email               varchar,
  name                text,
  locale              app_locale,
  step                account_deletion_step,
  kept_until          timestamptz,
  helper_access_ended boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH taken AS (
    DELETE FROM account_deletion_emails e
     WHERE e.user_id IN (
       SELECT w.user_id
       FROM account_deletion_emails w
       WHERE p_user_id IS NULL OR w.user_id = p_user_id
       ORDER BY w.created_at, w.user_id
       LIMIT p_limit)
    RETURNING e.user_id, e.step, e.helper_access_ended
  )
  SELECT u.id, u.email, concat_ws(' ', p.first_name, p.last_name), u.locale, k.step,
         u.deleted_at + interval '30 days', k.helper_access_ended
  FROM taken k
  JOIN users u ON u.id = k.user_id
  LEFT JOIN players p ON p.user_id = u.id
  WHERE u.closed_at IS NULL
    AND (k.step = 'cancelled') = (u.deleted_at IS NULL);
$$;

REVOKE EXECUTE ON FUNCTION claim_account_deletion_emails(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_account_deletion_emails(integer, uuid) TO service_role;
