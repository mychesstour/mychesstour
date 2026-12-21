-- =============================================================================
-- player_details: triggers (#1083)
-- =============================================================================

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_user();

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON player_details
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE CONSTRAINT TRIGGER trg_players_has_details
  AFTER INSERT ON players
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_player_has_details();

CREATE TRIGGER guard_contact_email
  BEFORE INSERT OR UPDATE OF contact_email ON player_details
  FOR EACH ROW EXECUTE FUNCTION guard_player_details_contact_email();
