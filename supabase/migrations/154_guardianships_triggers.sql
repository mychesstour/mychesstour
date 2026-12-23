-- =============================================================================
-- guardianships: triggers (#1087)
-- enforce_helper_guardian_exclusive sorts before enforce_guardianship_limit,
-- so it takes its locks first (see the function).
-- =============================================================================

CREATE TRIGGER enforce_guardianship_limit
  BEFORE INSERT OR UPDATE OF status, guardian_user_id ON guardianships
  FOR EACH ROW EXECUTE FUNCTION enforce_guardianship_limit();

CREATE TRIGGER enforce_helper_guardian_exclusive
  BEFORE INSERT OR UPDATE OF status, guardian_user_id, dependent_player_id, authorisation_method
  ON guardianships
  FOR EACH ROW EXECUTE FUNCTION enforce_helper_guardian_exclusive();

CREATE TRIGGER end_guardianships_on_deletion
  BEFORE UPDATE OF deleted_at ON users
  FOR EACH ROW EXECUTE FUNCTION end_guardianships_on_account_deletion();
