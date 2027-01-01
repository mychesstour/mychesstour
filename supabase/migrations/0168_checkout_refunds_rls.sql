-- =============================================================================
-- checkout_refunds: RLS (#1258)
-- Its policy reads refunds, so it comes with them (0172).
-- =============================================================================

ALTER TABLE checkout_refunds ENABLE ROW LEVEL SECURITY;
