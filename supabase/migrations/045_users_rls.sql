-- =============================================================================
-- users: RLS and policies (#1076)
-- "Platform admins can view all users" comes with user_global_roles (055),
-- where has_global_permission is created.
-- =============================================================================

ALTER TABLE users ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view own profile"
ON users FOR SELECT
USING ((SELECT auth.uid()) = id);
