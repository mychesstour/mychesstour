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

-- Append-only tables: refuses UPDATE and DELETE, for the server too. A change
-- made by a foreign key action (pg_trigger_depth() > 1) is let through, so a
-- parent's delete still cascades and a deleted account's id is still set
-- NULL. Shared by every append-only table.
CREATE FUNCTION guard_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'APPEND_ONLY: % rows are never changed or deleted', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_append_only() FROM PUBLIC, anon, authenticated;
