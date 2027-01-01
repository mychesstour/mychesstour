-- =============================================================================
-- users: deleting an account for good (#1050)
-- Setting users.deleted_at starts a deletion (start_account_deletion, 0009). It is
-- kept for 30 days from then, so that its owner can come back. A job
-- (/api/v1/cron/accounts) runs every two weeks and takes the accounts past that.
-- These read tables from every other part of the schema, so they come last.
-- =============================================================================

-- What has to be settled before an account can go, or NULL when nothing does.
-- Checked when the deletion starts, and again before the purge. A pending
-- handover needs an active guardianship, so the first check covers it. A
-- lapsed payment hold (past due_at) isn't waiting for money.
--
-- The owner of a deleted organization may go once they are its only staff:
-- an organization with staff must have an owner (0105).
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
      JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
      JOIN payments p ON p.id = f.payment_id
      JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
      JOIN registrations r ON r.id = f.registration_id
      LEFT JOIN players pl ON pl.id = r.player_id
      WHERE cr.processed_at IS NULL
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
--
-- An account that never paid is deleted, with its player. One that has paid is
-- closed: checkout_attempts.payer_user_id is RESTRICT, because payment records
-- are kept for at least 7 years, so the users row stays as an empty shell whose
-- player, email address and everything else is deleted, and nobody can sign in
-- to it. A free entry isn't a payment. Once its paid attempts are gone, the
-- shell is deleted.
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

REVOKE EXECUTE ON FUNCTION purge_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purge_account(uuid) TO service_role;
