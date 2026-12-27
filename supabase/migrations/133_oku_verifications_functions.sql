-- =============================================================================
-- oku_verifications: functions (#1085)
-- =============================================================================

-- The public OKU badge: whether a player's card is approved, as a PostgREST
-- computed field on players (`players?select=first_name,oku_verified`).
-- Returns only the boolean, never the row. SECURITY DEFINER, so it reads
-- oku_verifications past its RLS.
CREATE FUNCTION oku_verified(players)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM oku_verifications
    WHERE player_id = $1.id
      AND status = 'approved'
  );
$$;

REVOKE EXECUTE ON FUNCTION oku_verified(players) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION oku_verified(players) TO anon, authenticated, service_role;
