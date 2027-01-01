-- =============================================================================
-- national_players: RLS and policies (#1080)
-- Its set_updated_at trigger is created with national_ratings (0026), as the
-- doc lists it.
-- =============================================================================

ALTER TABLE national_players ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view national players"
ON national_players FOR SELECT
USING (true);
