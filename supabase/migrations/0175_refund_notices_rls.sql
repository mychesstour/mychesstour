-- =============================================================================
-- refund_notices: RLS (#1251)
-- Server only: RLS with no policies, so clients see nothing.
-- =============================================================================

ALTER TABLE refund_notices ENABLE ROW LEVEL SECURITY;
