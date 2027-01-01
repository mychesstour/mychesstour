-- =============================================================================
-- players: triggers (#1082)
-- player_details gets its own set_updated_at with its table (0037).
-- =============================================================================

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON players
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER assign_mct_id
  BEFORE INSERT OR UPDATE OF nationality, mct_id ON players
  FOR EACH ROW EXECUTE FUNCTION assign_mct_id();
