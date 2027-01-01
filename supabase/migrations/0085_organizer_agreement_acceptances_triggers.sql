-- =============================================================================
-- organizer_agreement_acceptances: triggers (#1094)
-- =============================================================================

CREATE TRIGGER guard_append_only
  BEFORE UPDATE OR DELETE ON organizer_agreement_acceptances
  FOR EACH ROW EXECUTE FUNCTION guard_append_only();
