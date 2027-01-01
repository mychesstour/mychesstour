-- =============================================================================
-- user_global_roles: functions (#1077)
-- =============================================================================

-- Whether a given user holds a global permission (e.g. platform admin).
-- Server-only.
CREATE FUNCTION has_global_permission_for_user(p_user_id uuid, p_permission varchar(50))
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_global_roles ugr
    JOIN role_permissions rp ON rp.role_id = ugr.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE ugr.user_id = p_user_id
      AND p.key = p_permission
  );
$$;

REVOKE EXECUTE ON FUNCTION has_global_permission_for_user(uuid, varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION has_global_permission_for_user(uuid, varchar) TO service_role;

-- Whether the caller holds a global permission; used in policies.
CREATE FUNCTION has_global_permission(p_permission varchar(50))
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT has_global_permission_for_user((SELECT auth.uid()), p_permission);
$$;

REVOKE EXECUTE ON FUNCTION has_global_permission(varchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_global_permission(varchar) TO anon, authenticated, service_role;

-- The acting user's permission, checked by the function that acts. A
-- server-only function that takes the id of the user acting checks that
-- user's permission itself, with the key its row of the permission matrix
-- names (platform.payout.queue, platform.commission.schedule, ...). Raises
-- 42501; p_code is the prefix of the message, which src matches on. A system
-- caller (the payout sweep) passes no actor, so queue_payout checks its actor
-- only when one is given. Was assert_platform_permission.
CREATE FUNCTION assert_global_permission(
  p_user_id    uuid,
  p_permission text,
  p_code       text DEFAULT 'FORBIDDEN'
)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL OR NOT has_global_permission_for_user(p_user_id, p_permission) THEN
    RAISE EXCEPTION '%: % is required', p_code, p_permission USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_global_permission(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION assert_global_permission(uuid, text, text) TO service_role;
