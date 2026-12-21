-- =============================================================================
-- players: functions (#1082)
-- =============================================================================

-- The caller's own player id: the players row of their account, NULL when
-- there is none.
CREATE FUNCTION app_player_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public.players WHERE user_id = auth.uid();
$$;

-- Who to alert when something needs a platform admin (an early payout to
-- review, a payout parked on CHIP Send budget): every live account holding
-- the given global permission. Server-only.
CREATE FUNCTION list_global_permission_holders(p_permission varchar(50))
RETURNS TABLE (user_id uuid, email varchar(255), first_name varchar(255))
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT u.id, u.email, pl.first_name
  FROM user_global_roles ugr
  JOIN role_permissions rp ON rp.role_id = ugr.role_id
  JOIN permissions p ON p.id = rp.permission_id
  JOIN users u ON u.id = ugr.user_id
  LEFT JOIN players pl ON pl.user_id = u.id
  WHERE p.key = p_permission
    AND u.deleted_at IS NULL;
$$;

REVOKE EXECUTE ON FUNCTION list_global_permission_holders(varchar) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_global_permission_holders(varchar) TO service_role;

-- A player's latest month of fide_ratings / national_ratings, as PostgREST
-- computed relationships, so a players select (or embed) can carry its
-- ratings in one request: `players(..., fide:current_fide_rating(standard))`.
-- PostgREST can't embed a view joined on a non-FK column. One row at most.
-- SECURITY INVOKER; the tables are public to read.
CREATE FUNCTION current_fide_rating(players)
RETURNS SETOF fide_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM fide_ratings r
  WHERE r.id = $1.fide_id
  ORDER BY r.month DESC
  LIMIT 1;
$$;

CREATE FUNCTION current_mcf_rating(players)
RETURNS SETOF national_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM national_ratings r
  WHERE r.id = $1.national_rating_id
    AND r.country = $1.national_rating_country
  ORDER BY r.month DESC
  LIMIT 1;
$$;
