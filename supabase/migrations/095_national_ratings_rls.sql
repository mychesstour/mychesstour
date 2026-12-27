-- =============================================================================
-- national_ratings: RLS and policies (#1081)
-- national_players has its own RLS (085).
-- =============================================================================

ALTER TABLE national_ratings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view MCF ratings"
ON national_ratings FOR SELECT
USING (true);
