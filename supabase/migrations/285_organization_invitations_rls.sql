-- =============================================================================
-- organization_invitations: RLS (#1100)
-- The doc lists no policies and every column is private: the server reads it
-- (pending_organization_invitations_for_user for the invitee's list).
-- =============================================================================

ALTER TABLE organization_invitations ENABLE ROW LEVEL SECURITY;
