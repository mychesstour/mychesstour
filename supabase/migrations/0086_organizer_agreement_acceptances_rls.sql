-- =============================================================================
-- organizer_agreement_acceptances: RLS and policies (#1094)
-- The agreement is first accepted in the application, so readers are those
-- who review applications.
-- =============================================================================

ALTER TABLE organizer_agreement_acceptances ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view organizer agreement acceptances"
ON organizer_agreement_acceptances FOR SELECT
USING (has_global_permission('platform.org_application.read'));
