-- =============================================================================
-- guardianship_age_out_notices: RLS (#1088)
-- Housekeeping read and written only by the service role: no policies.
-- =============================================================================

ALTER TABLE guardianship_age_out_notices ENABLE ROW LEVEL SECURITY;
