-- =============================================================================
-- MY Chess Tour IDs (#1260)
--
-- Swiss-Manager skips a player who has no national ID when it imports our
-- participant export. Every player gets an ID of ours, such as MY10000001: the
-- country code of their nationality and a number counted per country. It is 10
-- characters, the most Swiss-Manager takes.
--
-- A player gets it when their nationality is first saved, and keeps it for
-- good: a corrected nationality doesn't change it, and it is never given to
-- anyone else. It is stored whole because its letters can then differ from the
-- player's nationality.
-- =============================================================================

-- The last number given out per country. Server only: RLS without a policy.
CREATE TABLE mct_id_counters (
  country     char(2) NOT NULL,
  last_number integer NOT NULL,

  CONSTRAINT mct_id_counters_pkey PRIMARY KEY (country),
  CONSTRAINT chk_mct_id_counters_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_mct_id_counters_last_number CHECK (last_number BETWEEN 10000001 AND 99999999)
);

ALTER TABLE mct_id_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mct_id_counters FROM anon, authenticated;

ALTER TABLE players
  ADD COLUMN mct_id varchar(10),
  ADD CONSTRAINT uq_players_mct_id UNIQUE (mct_id),
  ADD CONSTRAINT chk_players_mct_id_shape
    CHECK (mct_id ~ '^[A-Z]{2}[1-9][0-9]{7}$' AND right(mct_id, 8)::integer >= 10000001);

-- Existing players, oldest first. The triggers are off so this isn't audited as
-- a change to each player and updated_at stays.
ALTER TABLE players DISABLE TRIGGER USER;

UPDATE players p
SET mct_id = n.nationality || n.number
FROM (
  SELECT id, nationality,
         10000000 + row_number() OVER (PARTITION BY nationality ORDER BY created_at, id) AS number
  FROM players
  WHERE nationality IS NOT NULL
) n
WHERE n.id = p.id;

ALTER TABLE players ENABLE TRIGGER USER;

INSERT INTO mct_id_counters (country, last_number)
SELECT left(mct_id, 2), max(right(mct_id, 8)::integer)
FROM players
WHERE mct_id IS NOT NULL
GROUP BY 1;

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

CREATE TRIGGER assign_mct_id
  BEFORE INSERT OR UPDATE OF nationality, mct_id ON players
  FOR EACH ROW EXECUTE FUNCTION assign_mct_id();
