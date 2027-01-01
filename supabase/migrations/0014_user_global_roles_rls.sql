-- =============================================================================
-- user_global_roles: RLS and policies (#1077)
-- Also the users policy that needs has_global_permission (0013).
-- =============================================================================

ALTER TABLE user_global_roles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view all users"
ON users FOR SELECT
USING (has_global_permission('platform.user.read'));

CREATE POLICY "Users can view own global roles"
ON user_global_roles FOR SELECT
USING ((SELECT auth.uid()) = user_id);

CREATE POLICY "Platform admins can view global roles"
ON user_global_roles FOR SELECT
USING (has_global_permission('platform.role.read'));
