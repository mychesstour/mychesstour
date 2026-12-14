-- =============================================================================
-- FIDE and MCF ratings by month (#1005, found in the third #861 review).
--
-- player_profiles held only the latest FIDE ratings and title, and a
-- national_rating that nothing wrote. Ratings now live in monthly history
-- tables keyed by the federation's own player id:
--
--   fide_ratings (fide_id, month): standard_rating, rapid_rating,
--     blitz_rating (NULL when FIDE has none) and title.
--   mcf_ratings (mcf_id, month): rating, MCF's single national rating.
--
-- No foreign key to player_profiles: a rating belongs to the federation's
-- player, and a row can outlive a profile's claim to the id. Neither table is
-- audited (public data, rewritten monthly). Anyone may read them; only the
-- service role writes.
--
-- Month: the FIDE source (Lichess, #767) returns current ratings with no
-- rating-list period, so month is the first day of the Malaysia month the sync
-- ran in. Two syncs in one month overwrite one row; the next month adds a row.
-- History starts at the first sync after this ships: nothing is backfilled,
-- and national_rating had no data to move. The MCF import is #1007.
--
-- Readers:
--   current_fide_ratings / current_mcf_ratings (security_invoker views): the
--     latest month per id.
--   current_fide_rating(player_profiles) / current_mcf_rating(player_profiles):
--     the same row for one profile, as PostgREST computed relationships, so a
--     player_profiles select (or embed) can carry its ratings in one request:
--     `player_profiles(..., fide:current_fide_rating(standard_rating, ...))`.
--     PostgREST can't embed a view joined on a non-FK column.
--
-- Neither gates on the name check. FIDE ratings and title count only when
-- player_profiles.fide_name_verified is true (ADR 0028); the app applies that
-- in one place (src/lib/fide/rating.ts). The sync stores every month whatever
-- the name check says, so a name fixed later shows that month's ratings.
--
-- player_profiles keeps fide_id and mcf_id (the player's claim to the id) and
-- fide_rating_synced_at, fide_name_verified and fide_verified_name, which
-- describe that claim. It drops fide_standard_rating, fide_rapid_rating,
-- fide_blitz_rating, title, national_rating and chk_player_ratings_positive.
--
-- Comment drift outside this file, fixed at the next flatten: the
-- player_profiles column comment in 001 still describes the rating columns.
-- =============================================================================

CREATE TABLE fide_ratings (
  fide_id         integer     NOT NULL,
  month           date        NOT NULL,
  standard_rating smallint,
  rapid_rating    smallint,
  blitz_rating    smallint,
  title           chess_title,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fide_id, month),
  CONSTRAINT chk_fide_ratings_fide_id_positive CHECK (fide_id > 0),
  CONSTRAINT chk_fide_ratings_month_first_day
    CHECK (month = date_trunc('month', month::timestamp)::date),
  CONSTRAINT chk_fide_ratings_positive
    CHECK (standard_rating > 0 AND rapid_rating > 0 AND blitz_rating > 0)
);

CREATE TABLE mcf_ratings (
  mcf_id     integer     NOT NULL,
  month      date        NOT NULL,
  rating     smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mcf_id, month),
  CONSTRAINT chk_mcf_ratings_mcf_id_positive CHECK (mcf_id > 0),
  CONSTRAINT chk_mcf_ratings_month_first_day
    CHECK (month = date_trunc('month', month::timestamp)::date),
  CONSTRAINT chk_mcf_ratings_positive CHECK (rating > 0)
);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON fide_ratings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON mcf_ratings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE fide_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcf_ratings  ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view FIDE ratings"
ON fide_ratings FOR SELECT
USING (true);

CREATE POLICY "Anyone can view MCF ratings"
ON mcf_ratings FOR SELECT
USING (true);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON fide_ratings FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON mcf_ratings  FROM anon, authenticated;
GRANT SELECT ON fide_ratings, mcf_ratings TO anon, authenticated;

CREATE VIEW current_fide_ratings WITH (security_invoker = true) AS
  SELECT DISTINCT ON (fide_id) *
  FROM fide_ratings
  ORDER BY fide_id, month DESC;

CREATE VIEW current_mcf_ratings WITH (security_invoker = true) AS
  SELECT DISTINCT ON (mcf_id) *
  FROM mcf_ratings
  ORDER BY mcf_id, month DESC;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON current_fide_ratings FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON current_mcf_ratings  FROM anon, authenticated;
GRANT SELECT ON current_fide_ratings, current_mcf_ratings TO anon, authenticated;

-- PostgREST computed relationships (one row at most): a profile's latest
-- month. SECURITY INVOKER; the tables are public to read.
CREATE FUNCTION current_fide_rating(player_profiles)
RETURNS SETOF fide_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM fide_ratings r
  WHERE r.fide_id = $1.fide_id
  ORDER BY r.month DESC
  LIMIT 1;
$$;

CREATE FUNCTION current_mcf_rating(player_profiles)
RETURNS SETOF mcf_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM mcf_ratings r
  WHERE r.mcf_id = $1.mcf_id
  ORDER BY r.month DESC
  LIMIT 1;
$$;

ALTER TABLE player_profiles
  DROP CONSTRAINT chk_player_ratings_positive,
  DROP COLUMN fide_standard_rating,
  DROP COLUMN fide_rapid_rating,
  DROP COLUMN fide_blitz_rating,
  DROP COLUMN title,
  DROP COLUMN national_rating;
