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

-- Whether the account behind a player is soft-deleted; used by the players
-- policy. SECURITY DEFINER because a visitor can't read users. False for a
-- dependent with no account.
CREATE FUNCTION player_account_is_deleted(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM players p
    JOIN users u ON u.id = p.user_id
    WHERE p.id = p_player_id
      AND u.deleted_at IS NOT NULL
  );
$$;

REVOKE EXECUTE ON FUNCTION player_account_is_deleted(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION player_account_is_deleted(uuid) TO anon, authenticated, service_role;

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

-- A player's latest month of fide_ratings, as a PostgREST computed
-- relationship, so a players select (or embed) can carry it in one request:
-- `players(..., fide:current_fide_rating(standard))`. PostgREST can't embed a
-- view joined on a non-FK column. One row at most. SECURITY INVOKER; the table
-- is public to read. An unverified id has no rating: it may be listed, but as
-- somebody else.
CREATE FUNCTION current_fide_rating(players)
RETURNS SETOF fide_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM fide_ratings r
  WHERE $1.fide_rating_verified
    AND r.id = $1.fide_id
  ORDER BY r.month DESC
  LIMIT 1;
$$;

-- Gives a player their ID when the nationality is first set, and refuses any
-- change to it after that. The counter row is locked until the transaction
-- ends, so two players saved at once get different numbers, and one that is
-- rolled back leaves no gap.
--
-- An ID may be written by hand only on a player who has none, and only one that
-- was already given out: merging two records of one person keeps the ID of the
-- record that goes away. SECURITY DEFINER because sign-up and the session
-- client write players, and neither may read the counters.
CREATE FUNCTION assign_mct_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_number integer;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.mct_id IS NOT NULL THEN
    IF NEW.mct_id IS DISTINCT FROM OLD.mct_id THEN
      RAISE EXCEPTION 'MCT_ID_FIXED: a player''s MCT ID never changes'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.mct_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM mct_id_counters c
      WHERE c.country = left(NEW.mct_id, 2)
        AND c.last_number >= right(NEW.mct_id, 8)::integer
    ) THEN
      RAISE EXCEPTION 'MCT_ID_NOT_ISSUED: % was never given out', NEW.mct_id
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.nationality IS NOT NULL THEN
    INSERT INTO mct_id_counters AS c (country, last_number)
    VALUES (NEW.nationality, 10000001)
    ON CONFLICT (country) DO UPDATE SET last_number = c.last_number + 1
    RETURNING c.last_number INTO v_number;
    NEW.mct_id := NEW.nationality || v_number;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION assign_mct_id() FROM PUBLIC, anon, authenticated;
