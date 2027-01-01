-- =============================================================================
-- player_national_rating_ids: triggers (#1247)
-- =============================================================================

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON player_national_rating_ids
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
