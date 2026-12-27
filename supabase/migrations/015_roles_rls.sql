-- =============================================================================
-- roles: RLS and policies (#1073)
-- =============================================================================

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Signed-in users can read roles"
ON roles FOR SELECT
TO authenticated
USING (true);
