-- =============================================================================
-- account_deletion_emails: functions (#1052)
-- =============================================================================

-- Takes the emails waiting, oldest first, or only p_user_id's. Taking one
-- deletes its row, so two callers never both send it. kept_until is the end of
-- the 30 days in accounts_due_for_purge (0203).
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
