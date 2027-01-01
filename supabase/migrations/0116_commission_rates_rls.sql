-- =============================================================================
-- commission_rates: RLS and policies (#1101)
-- =============================================================================

ALTER TABLE commission_rates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view the commission schedule"
ON commission_rates FOR SELECT
USING (has_global_permission('platform.commission.read'));
