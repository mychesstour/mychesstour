-- =============================================================================
-- fide_ratings: RLS and policies (#1079)
-- =============================================================================

ALTER TABLE fide_ratings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view FIDE ratings"
ON fide_ratings FOR SELECT
USING (true);
