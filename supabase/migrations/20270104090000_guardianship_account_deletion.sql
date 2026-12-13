-- =============================================================================
-- Cover the guardianship tables in account deletion (#965, from the #861
-- review).
--
-- anonymise_user_audit_logs left three audited tables alone, so a deleted
-- account's email address and the nature of its links to other accounts
-- survived in audit_logs:
--   account_claims       the player's email address, found by either id
--   helper_invitations   the helper's email address, found by the player's id
--                        or by any address the account has had (by mailbox,
--                        canonical_email, as matching works since #961)
--   guardianships        relationship, basis and authorisation method, found
--                        by either id
-- Ids, states and times are kept, as for organization invitations. The
-- organization invitation keep-list also gains last_sent_at (#961) and
-- role_scope (#960), which it was blanking.
--
-- The runbook (docs/wiki/account-deletion.md) now covers the ON DELETE
-- RESTRICT keys that refuse DELETE FROM users: guardianships (either side),
-- helper_invitations.player_user_id, account_claims (either side) and
-- sensitive_data_consents.granted_by.
-- =============================================================================

CREATE OR REPLACE FUNCTION anonymise_user_audit_logs(p_user_id uuid)
 RETURNS TABLE(snapshots_anonymised integer, changed_by_cleared integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  c_keep_users           constant text[] := ARRAY[
    'id', 'verified_at', 'terms_version', 'terms_accepted_at',
    'created_at', 'updated_at', 'deleted_at'
  ];
  c_keep_player_profiles constant text[] := ARRAY['user_id', 'created_at', 'updated_at'];
  -- The account number is already masked to its last 4 on the way in; the
  -- holder's name and the bank are what is left to strip.
  c_keep_player_bank     constant text[] := ARRAY[
    'id', 'user_id', 'status', 'is_active', 'verified_at', 'created_at', 'updated_at'
  ];
  -- The address is what identifies the invitee; token_hash is already masked
  -- and goes too.
  c_keep_invitations     constant text[] := ARRAY[
    'id', 'organization_id', 'role_id', 'role_scope', 'status', 'invited_by', 'created_at',
    'last_sent_at', 'expires_at', 'responded_at', 'responded_by'
  ];
  -- Guardianship tables (#965): ids, states and times survive. What goes is the
  -- address (a claim's is the player's, a helper invitation's the helper's),
  -- the token hash, and what the link says about the person: relationship,
  -- basis and authorisation method. A guardianship keeps the Terms version and
  -- time, the evidence of who accepted the Terms for a minor, as users does.
  c_keep_guardianships   constant text[] := ARRAY[
    'id', 'guardian_user_id', 'dependent_user_id', 'status', 'terms_version',
    'terms_accepted_at', 'created_at', 'revoked_at'
  ];
  c_keep_account_claims  constant text[] := ARRAY[
    'id', 'dependent_user_id', 'guardian_user_id', 'status', 'created_at',
    'expires_at', 'accepted_at', 'cancelled_at'
  ];
  c_keep_helper_invites  constant text[] := ARRAY[
    'id', 'player_user_id', 'status', 'created_at', 'last_sent_at', 'expires_at',
    'responded_at', 'responded_by', 'guardianship_id'
  ];
  c_financial            constant text[] := ARRAY[
    'payments', 'refunds', 'payouts', 'registrations', 'prize_awards', 'prize_fundings',
    'checkout_attempts'
  ];
  v_bank_rows            integer;
  v_invitation_rows      integer;
  v_guardianship_rows    integer;
  v_emails               text[];
  v_mailboxes            text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users row, or set deleted_at, before anonymising its audit history.';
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

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM (VALUES ('users', c_keep_users), ('player_profiles', c_keep_player_profiles)) AS k(table_name, keep)
  WHERE a.table_name = k.table_name
    AND a.record_id  = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS snapshots_anonymised = ROW_COUNT;

  -- A player bank account's audit rows are keyed by the account's own id, so
  -- they are found by the owner recorded inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_bank),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_bank)
  WHERE a.table_name = 'player_bank_accounts'
    AND COALESCE(a.new_data, a.old_data) ->> 'user_id' = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_player_bank)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_player_bank));
  GET DIAGNOSTICS v_bank_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_bank_rows;

  -- Invitations addressed to the user, found by address (the email never
  -- changes on an invitation row, so either snapshot carries it).
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_invitations),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_invitations)
  WHERE a.table_name = 'organization_invitations'
    AND lower(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_emails)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_invitations)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_invitations));
  GET DIAGNOSTICS v_invitation_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_invitation_rows;

  -- Guardianships and account claims they were either side of, found by the
  -- ids inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM (VALUES ('guardianships', c_keep_guardianships),
               ('account_claims', c_keep_account_claims)) AS k(table_name, keep)
  WHERE a.table_name = k.table_name
    AND p_user_id::text IN (COALESCE(a.new_data, a.old_data) ->> 'guardian_user_id',
                            COALESCE(a.new_data, a.old_data) ->> 'dependent_user_id')
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS v_guardianship_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_guardianship_rows;

  -- Helper invitations they sent, or that reached their mailbox at any address
  -- the account has had.
  SELECT array_agg(DISTINCT canonical_email(e)) INTO v_mailboxes FROM unnest(v_emails) AS e;
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_helper_invites),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_helper_invites)
  WHERE a.table_name = 'helper_invitations'
    AND (   COALESCE(a.new_data, a.old_data) ->> 'player_user_id' = p_user_id::text
         OR canonical_email(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_mailboxes))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_helper_invites)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_helper_invites));
  GET DIAGNOSTICS v_guardianship_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_guardianship_rows;

  UPDATE audit_logs
  SET changed_by = NULL
  WHERE changed_by = p_user_id
    AND table_name <> ALL (c_financial);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$function$;
