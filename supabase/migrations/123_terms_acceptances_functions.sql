-- =============================================================================
-- terms_acceptances: functions (#1084)
-- =============================================================================

-- on_behalf_basis is NULL exactly when on_behalf is the player whose
-- user_id = accepted_by. Checked on insert only: the table is append-only,
-- and an account deletion later sets accepted_by NULL.
CREATE FUNCTION check_terms_acceptance_basis()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_own boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM players WHERE id = NEW.on_behalf AND user_id = NEW.accepted_by
  ) INTO v_own;

  IF (NEW.on_behalf_basis IS NULL) <> v_own THEN
    RAISE EXCEPTION 'TERMS_BASIS_MISMATCH: on_behalf_basis must be NULL exactly when the Terms are accepted for the account holder''s own player'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_terms_acceptance_basis() FROM PUBLIC, anon, authenticated;
