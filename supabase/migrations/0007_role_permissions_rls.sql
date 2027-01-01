-- =============================================================================
-- role_permissions: RLS and policies (#1075)
-- =============================================================================

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Signed-in users can read role_permissions"
ON role_permissions FOR SELECT
TO authenticated
USING (true);
