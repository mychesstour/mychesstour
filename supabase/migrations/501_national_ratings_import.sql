-- =============================================================================
-- 501 — Import of the national rating lists (#1007)
--
-- import_national_ratings() stores one downloaded list in one transaction, so
-- readers never see half of it: the federation's players, the month's ratings,
-- and players missing from the list as 'inactive'. It writes only what
-- changed, so importing the same list twice changes nothing. A list with fewer
-- than half of the players active today is refused (LIST_TOO_SMALL): it is a
-- broken download, and storing it would mark most players inactive.
--
-- removed_national_players remembers the records deleted with an account
-- (#1050), so the next import doesn't bring them back. It keeps an HMAC-SHA256
-- of "<country>:<id>" with the server secret IDENTITY_HASH_KEY, not the id: the
-- federation publishes the names, so a bare id, or a plain hash of one, would
-- still say who the player is. The app compares the hashes before it calls the
-- import. No client may read it.
-- =============================================================================

CREATE TABLE removed_national_players (
  country    char(2) NOT NULL,
  id_hash    char(64) NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT removed_national_players_pkey PRIMARY KEY (country, id_hash),
  CONSTRAINT chk_removed_national_players_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_removed_national_players_id_hash_hex CHECK (id_hash ~ '^[0-9a-f]{64}$')
);

ALTER TABLE removed_national_players ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON removed_national_players FROM anon, authenticated;

-- p_players is the whole list: [{"id": 220300003, "name": "...", "rating": 1500 | null}, ...]
CREATE FUNCTION import_national_ratings(p_country text, p_month date, p_players jsonb)
RETURNS TABLE (listed integer, added integer, rated integer, dropped integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_listed  integer := jsonb_array_length(p_players);
  v_active  integer;
  v_added   integer;
  v_rated   integer;
  v_dropped integer;
BEGIN
  -- Two imports at once would take the same rows in different orders.
  PERFORM pg_advisory_xact_lock(hashtext('import_national_ratings'), hashtext(p_country));

  SELECT count(*) INTO v_active
  FROM national_players p
  WHERE p.country = p_country AND p.status = 'active';

  IF v_listed = 0 OR v_listed * 2 < v_active THEN
    RAISE EXCEPTION 'LIST_TOO_SMALL: % players listed, % active', v_listed, v_active
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*) INTO v_added
  FROM jsonb_to_recordset(p_players) AS l(id integer)
  WHERE NOT EXISTS (
    SELECT 1 FROM national_players p WHERE p.id = l.id AND p.country = p_country
  );

  INSERT INTO national_players AS p (id, country, name)
  SELECT l.id, p_country, l.name
  FROM jsonb_to_recordset(p_players) AS l(id integer, name text)
  ON CONFLICT ON CONSTRAINT national_players_pkey DO UPDATE
    SET name = EXCLUDED.name, status = 'active'
    WHERE p.name <> EXCLUDED.name OR p.status <> 'active';

  INSERT INTO national_ratings AS r (id, country, month, rating)
  SELECT l.id, p_country, p_month, l.rating
  FROM jsonb_to_recordset(p_players) AS l(id integer, rating smallint)
  ON CONFLICT ON CONSTRAINT national_ratings_pkey DO UPDATE
    SET rating = EXCLUDED.rating
    WHERE r.rating IS DISTINCT FROM EXCLUDED.rating;
  GET DIAGNOSTICS v_rated = ROW_COUNT;

  UPDATE national_players p
  SET status = 'inactive'
  WHERE p.country = p_country
    AND p.status = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_players) AS l(id integer) WHERE l.id = p.id
    );
  GET DIAGNOSTICS v_dropped = ROW_COUNT;

  RETURN QUERY SELECT v_listed, v_added, v_rated, v_dropped;
END;
$$;

REVOKE EXECUTE ON FUNCTION import_national_ratings(text, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION import_national_ratings(text, date, jsonb) TO service_role;
