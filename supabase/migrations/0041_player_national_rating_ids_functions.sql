-- =============================================================================
-- player_national_rating_ids: functions (#1247)
-- =============================================================================

-- The latest rating of one national rating id, as a PostgREST computed relationship:
-- `player_national_rating_ids(..., current:current_national_rating(rating))`. An
-- unverified id has none: it may be listed, but as somebody else.
CREATE FUNCTION current_national_rating(player_national_rating_ids)
RETURNS SETOF national_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM national_ratings r
  WHERE $1.verified
    AND r.id = $1.national_rating_id
    AND r.country = $1.country
  ORDER BY r.month DESC
  LIMIT 1;
$$;

-- Marks the given players' ids as verified and returns how many it marked.
-- p_claims: [{"player_id": "...", "id": 261200098}, ...], those whose name the
-- app has matched against the list. An id changed since then is left alone, and
-- so is one another player has verified. Of two players with the same id and a
-- matching name, the one who added it first gets it.
CREATE FUNCTION verify_national_rating_ids(p_country text, p_claims jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_verified integer;
BEGIN
  UPDATE player_national_rating_ids n
  SET verified = true
  FROM (
    SELECT DISTINCT ON (c.id) f.player_id
    FROM jsonb_to_recordset(p_claims) AS c(player_id uuid, id integer)
    JOIN player_national_rating_ids f ON f.player_id = c.player_id AND f.country = p_country
    WHERE f.national_rating_id = c.id
      AND NOT f.verified
      AND EXISTS (
        SELECT 1 FROM national_players l WHERE l.id = c.id AND l.country = p_country
      )
      AND NOT EXISTS (
        SELECT 1 FROM player_national_rating_ids o
        WHERE o.national_rating_id = c.id AND o.country = p_country AND o.verified
      )
    ORDER BY c.id, f.updated_at, f.player_id
  ) due
  WHERE n.player_id = due.player_id AND n.country = p_country;
  GET DIAGNOSTICS v_verified = ROW_COUNT;

  RETURN v_verified;
END;
$$;

REVOKE EXECUTE ON FUNCTION verify_national_rating_ids(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION verify_national_rating_ids(text, jsonb) TO service_role;
