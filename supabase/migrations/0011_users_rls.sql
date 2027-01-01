-- =============================================================================
-- users: RLS and policies (#1076)
-- "Platform admins can view all users" comes with user_global_roles (0014),
-- where has_global_permission is created; it shows deactivated accounts too.
-- =============================================================================

ALTER TABLE users ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own profile"
ON users FOR SELECT
USING ((SELECT auth.uid()) = id AND deleted_at IS NULL);
