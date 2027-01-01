-- =============================================================================
-- audit_logs: RLS and policies (#1093)
-- "Org admins can view org-scoped audit logs" comes with organization_staff
-- (#1099).
-- =============================================================================

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view all audit logs"
ON audit_logs FOR SELECT
USING (has_global_permission('platform.audit_log.read'));

-- The account holder sees the history of their own account and player rows.
CREATE POLICY "Users can view own account audit logs"
ON audit_logs FOR SELECT
USING (
  (table_name = 'users' AND record_id = (SELECT auth.uid())::text)
  OR (table_name IN ('players', 'player_details', 'player_national_rating_ids')
      AND record_id = app_player_id()::text)
);
