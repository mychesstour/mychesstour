-- =============================================================================
-- organization_invitations: RLS and policies (#1100, #966)
-- =============================================================================

ALTER TABLE organization_invitations ENABLE ROW LEVEL SECURITY;

-- token_hash, and who revoked an invitation, are not for clients.
REVOKE SELECT ON organization_invitations FROM anon, authenticated;
GRANT SELECT (id, organization_id, email, role_id, status, invited_by, sent_at, expires_at)
  ON organization_invitations TO authenticated;

-- The subquery runs under the users policies, so a deactivated account (which
-- can't read its own row) sees none. The organization's own list isn't given a
-- policy: an inviter who was also invited elsewhere would get both lists mixed.
CREATE POLICY "Invitees can view their pending invitations"
ON organization_invitations FOR SELECT
TO authenticated
USING (
  status = 'pending'
  AND expires_at > now()
  AND canonical_email(email) = (
    SELECT u.email_canonical FROM users u
    WHERE u.id = (SELECT auth.uid()) AND u.deleted_at IS NULL
  )
);
