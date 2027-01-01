-- =============================================================================
-- fide_ratings: triggers (#1079)
-- =============================================================================

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON fide_ratings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
