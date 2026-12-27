-- =============================================================================
-- permissions: RLS and policies (#1074)
-- =============================================================================

ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Signed-in users can read permissions"
ON permissions FOR SELECT
TO authenticated
USING (true);
