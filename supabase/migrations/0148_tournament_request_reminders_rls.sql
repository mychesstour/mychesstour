-- =============================================================================
-- tournament_request_reminders: RLS (#1186)
-- Only the daily job reads or writes it, through
-- claim_tournament_request_reminders: RLS with no policies, so clients see
-- nothing.
-- =============================================================================

ALTER TABLE tournament_request_reminders ENABLE ROW LEVEL SECURITY;
