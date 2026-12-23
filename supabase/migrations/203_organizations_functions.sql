-- =============================================================================
-- organizations: functions (#1092)
-- =============================================================================

-- Raises NAME_TAKEN if an approved, active organization other than
-- p_except_org_id already uses p_name (case-insensitive). A pending one
-- doesn't count. Not a race guard on its own: two approvals of the same name
-- are stopped by uq_organizations_name_active.
CREATE FUNCTION assert_org_name_available(
  p_name          varchar(255),
  p_except_org_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM organizations
     WHERE lower(name) = lower(p_name)
       AND approved_at IS NOT NULL
       AND deleted_at IS NULL
       AND id IS DISTINCT FROM p_except_org_id
  ) THEN
    RAISE EXCEPTION 'NAME_TAKEN: an approved organization already uses this name'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_org_name_available(varchar, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_org_name_available(varchar, uuid) TO service_role;
