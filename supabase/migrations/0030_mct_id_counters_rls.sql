-- =============================================================================
-- mct_id_counters: RLS (#1260)
-- Server only: RLS without a policy.
-- =============================================================================

ALTER TABLE mct_id_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON mct_id_counters FROM anon, authenticated;
