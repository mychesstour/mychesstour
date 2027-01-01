-- =============================================================================
-- bug_reports: RLS and policies (#1121)
-- =============================================================================

ALTER TABLE bug_reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view bug reports"
ON bug_reports FOR SELECT
USING (has_global_permission('platform.bug_report.read'));
