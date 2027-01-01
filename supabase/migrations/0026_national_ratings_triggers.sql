-- =============================================================================
-- national_ratings: triggers (#1081)
-- set_updated_at goes on national_ratings and national_players, which both
-- have updated_at.
-- =============================================================================

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON national_players
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON national_ratings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
