-- =============================================================================
-- 503 — National ids the federation hasn't listed yet (#1192)
--
-- A player who has just joined their federation has a valid id before it is on
-- the published list. players.national_rating_verified says whether the id was
-- found there under the player's name. The monthly import (502) sets it once
-- the id is listed.
--
-- national_players holds only what a federation published, so an unverified id
-- has no row there and the foreign key goes. The app and verify_national_ids()
-- check the list before they set the flag.
--
-- An id is unique only once verified: a mistyped number must not stop its real
-- owner from adding it.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE players
  ADD COLUMN national_rating_verified boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT players_national_rating_id_national_rating_country_fkey,
  DROP CONSTRAINT uq_players_national_rating;

-- The foreign key let only listed ids in.
UPDATE players SET national_rating_verified = true WHERE national_rating_id IS NOT NULL;

-- The first two came with the foreign key.
ALTER TABLE players
  ADD CONSTRAINT chk_players_national_rating_id_positive
    CHECK (national_rating_id > 0),
  ADD CONSTRAINT chk_players_national_rating_country_iso
    CHECK (national_rating_country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT chk_players_national_rating_verified_has_id
    CHECK (national_rating_id IS NOT NULL OR NOT national_rating_verified);

CREATE UNIQUE INDEX uq_players_national_rating
  ON players (national_rating_country, national_rating_id)
  WHERE national_rating_verified;

-- An unverified id has no rating: it may be listed, but as somebody else.
CREATE OR REPLACE FUNCTION current_mcf_rating(players)
RETURNS SETOF national_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM national_ratings r
  WHERE $1.national_rating_verified
    AND r.id = $1.national_rating_id
    AND r.country = $1.national_rating_country
  ORDER BY r.month DESC
  LIMIT 1;
$$;

-- Marks the given players' ids as verified and returns how many it marked.
-- p_claims: [{"player_id": "...", "id": 261200098}, ...], those whose name the
-- app has matched against the list. An id changed since then is left alone, and
-- so is one another player has verified. Of two players with the same id and a
-- matching name, the one added first gets it.
CREATE FUNCTION verify_national_ids(p_country text, p_claims jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_verified integer;
BEGIN
  UPDATE players p
  SET national_rating_verified = true
  FROM (
    SELECT DISTINCT ON (c.id) f.id AS player_id
    FROM jsonb_to_recordset(p_claims) AS c(player_id uuid, id integer)
    JOIN players f ON f.id = c.player_id
    WHERE f.national_rating_id = c.id
      AND f.national_rating_country = p_country
      AND NOT f.national_rating_verified
      AND EXISTS (
        SELECT 1 FROM national_players n WHERE n.id = c.id AND n.country = p_country
      )
      AND NOT EXISTS (
        SELECT 1 FROM players o
        WHERE o.national_rating_id = c.id
          AND o.national_rating_country = p_country
          AND o.national_rating_verified
      )
    ORDER BY c.id, f.created_at, f.id
  ) due
  WHERE p.id = due.player_id;
  GET DIAGNOSTICS v_verified = ROW_COUNT;

  RETURN v_verified;
END;
$$;

REVOKE EXECUTE ON FUNCTION verify_national_ids(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION verify_national_ids(text, jsonb) TO service_role;
