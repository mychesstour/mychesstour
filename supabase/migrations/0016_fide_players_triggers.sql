-- =============================================================================
-- fide_players: triggers (#1078)
-- =============================================================================

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON fide_players
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
