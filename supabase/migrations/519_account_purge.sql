-- =============================================================================
-- 519 — Deleting an account for good, 30 days after it was asked for (#1050)
--
-- Setting users.deleted_at starts a deletion. Until now support did the rest by
-- hand. A job (/api/v1/cron/accounts) now finishes it:
--
--   - an account that never paid is deleted, with its player;
--   - an account that has paid is closed. checkout_attempts.payer_user_id is
--     RESTRICT, because payment records are kept for at least 7 years, so the
--     users row stays as an empty shell: its player, email address and
--     everything else is deleted, and nobody can sign in to it. A free entry
--     isn't a payment. Once its paid attempts are gone, the shell is deleted.
--
-- An account is kept for 30 days from the request, so that its owner can come
-- back. The job runs every two weeks and takes the accounts past that.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE users
  ADD COLUMN closed_at timestamptz,
  ADD CONSTRAINT chk_users_closed_is_deleted
    CHECK (closed_at IS NULL OR deleted_at IS NOT NULL);

-- What has to be settled before an account can go, or NULL when nothing does.
-- Checked when the deletion starts, and again before the purge. A pending
-- handover needs an active guardianship, so the first check covers it. A
-- lapsed payment hold (past due_at) isn't waiting for money.
--
-- The owner of a deleted organization may go once they are its only staff:
-- an organization with staff must have an owner (273).
CREATE FUNCTION account_deletion_blocker(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM guardianships
      WHERE guardian_user_id = p_user_id AND status = 'active'
    ) THEN 'GUARDIAN_HAS_DEPENDENTS'
    WHEN EXISTS (
      SELECT 1
      FROM organization_staff s
      JOIN roles r ON r.id = s.role_id
      JOIN organizations o ON o.id = s.organization_id
      WHERE s.user_id = p_user_id
        AND r.name = 'owner'
        AND (o.deleted_at IS NULL OR EXISTS (
          SELECT 1 FROM organization_staff other
          WHERE other.organization_id = o.id AND other.user_id <> p_user_id))
    ) THEN 'ACCOUNT_OWNS_ORGANIZATION'
    WHEN EXISTS (
      SELECT 1 FROM user_global_roles WHERE user_id = p_user_id
    ) THEN 'ACCOUNT_HAS_GLOBAL_ROLE'
    WHEN EXISTS (
      SELECT 1
      FROM registrations r
      JOIN payments p ON p.id = r.current_payment_id
      JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
      LEFT JOIN players pl ON pl.id = r.player_id
      WHERE r.status = 'pending_payment'
        AND a.due_at > now()
        AND p_user_id IN (a.payer_user_id, pl.user_id)
    ) THEN 'ACCOUNT_HAS_PENDING_PAYMENT'
    WHEN EXISTS (
      SELECT 1
      FROM refunds f
      JOIN payments p ON p.id = f.payment_id
      JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
      JOIN registrations r ON r.id = f.registration_id
      LEFT JOIN players pl ON pl.id = r.player_id
      WHERE f.processed_at IS NULL
        AND p_user_id IN (a.payer_user_id, pl.user_id)
    ) THEN 'ACCOUNT_HAS_PENDING_REFUND'
    WHEN EXISTS (
      SELECT 1
      FROM registrations r
      JOIN players pl ON pl.id = r.player_id
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE pl.user_id = p_user_id
        AND r.status = 'confirmed'
        AND t.status = 'published'
        AND t.end_date >= (now() AT TIME ZONE t.timezone)::date
    ) THEN 'ACCOUNT_HAS_UPCOMING_ENTRY'
  END;
$$;

REVOKE EXECUTE ON FUNCTION account_deletion_blocker(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION account_deletion_blocker(uuid) TO service_role;

-- When users.deleted_at is first set: refused while something is unsettled,
-- and an application for an organization that was never approved is withdrawn.
-- Its documents then go 30 days later with the document purge, before the
-- account does. Signing in again doesn't bring the application back.
CREATE FUNCTION start_account_deletion()
RETURNS trigger
LANGUAGE plpgsql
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

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION start_account_deletion() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER start_account_deletion
  BEFORE UPDATE OF deleted_at ON users
  FOR EACH ROW
  WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION start_account_deletion();

-- A closed account never comes back. (Otherwise as in 043.)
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
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION reactivate_account_on_sign_in() FROM PUBLIC, anon, authenticated;

-- The accounts the job has to work on, those with nothing unsettled first and
-- the longest waiting first. A closed account comes back here while its login
-- still exists (Supabase Auth deletes that, outside purge_account's
-- transaction), and when its last paid attempt is gone. SECURITY DEFINER to
-- read auth.users.
CREATE FUNCTION accounts_due_for_purge(p_limit integer)
RETURNS TABLE (user_id uuid, player_id uuid, blocked_by text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, p.id, b.blocked_by
  FROM users u
  JOIN auth.users au ON au.id = u.id
  LEFT JOIN players p ON p.user_id = u.id
  CROSS JOIN LATERAL (SELECT account_deletion_blocker(u.id) AS blocked_by) b
  WHERE u.deleted_at <= now() - interval '30 days'
    AND (u.closed_at IS NULL
         OR au.deleted_at IS NULL
         OR NOT EXISTS (SELECT 1 FROM checkout_attempts a
                         WHERE a.payer_user_id = u.id AND a.status = 'paid'))
  ORDER BY (b.blocked_by IS NOT NULL), u.deleted_at, u.id
  LIMIT p_limit;
$$;

REVOKE EXECUTE ON FUNCTION accounts_due_for_purge(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION accounts_due_for_purge(integer) TO service_role;

-- Deletes or closes one account, in one transaction, after the server has
-- deleted its files. Checks again, under lock, that the owner hasn't come back
-- (ACCOUNT_NOT_DUE) and that nothing is unsettled (ACCOUNT_IN_FLIGHT).
-- Returns 'deleted', or 'closed' when the account has paid: the server then
-- has to delete the login through Supabase Auth, which frees the email address
-- there. Calling it again for a closed account changes nothing.
--
-- purge_account_audit_logs comes last, because the deletes write audit rows
-- too. SECURITY DEFINER to delete from auth.users, which cascades to users and
-- from there to the player.
CREATE FUNCTION purge_account(p_user_id uuid)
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
             closed_at   = now()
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

REVOKE EXECUTE ON FUNCTION purge_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purge_account(uuid) TO service_role;

-- As in 516, and a prize whose winner was deleted, or is being deleted, comes
-- back without a player, so the page can say so instead of leaving the prize
-- out. winner_entered_at stays when the player goes, which tells it from a
-- prize nobody won. It names nobody, so an OKU prize is no exception.
CREATE OR REPLACE FUNCTION public_tournament_winners(p_tournament_id uuid)
RETURNS TABLE (prize_id uuid, player_id uuid, first_name varchar, last_name varchar)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT z.id, p.id, p.first_name, p.last_name
  FROM tournament_prizes z
  JOIN tournament_prize_categories c ON c.id = z.category_id
  JOIN tournaments t ON t.id = z.tournament_id
  LEFT JOIN players p ON p.id = z.winner AND NOT player_account_is_deleted(p.id)
  WHERE z.tournament_id = p_tournament_id
    AND z.winner_entered_at IS NOT NULL
    AND t.status = 'published'
    AND (p.id IS NULL OR NOT c.is_oku OR COALESCE((
      SELECT s.withdrawn_at IS NULL AND s.version >= '2026-12-29'
      FROM sensitive_data_consents s
      WHERE s.player_id = p.id AND s.category = 'health'
      ORDER BY s.id DESC
      LIMIT 1
    ), false));
$$;

REVOKE EXECUTE ON FUNCTION public_tournament_winners(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_tournament_winners(uuid) TO anon, authenticated, service_role;
