-- =============================================================================
-- players (#1082)
-- A person who plays (#1000): an account holder's player record, or a
-- dependent with no account. Holds only what a public profile shows, so
-- anyone may read it, and public pages read it with the session client.
-- Everything private about the player is elsewhere: personal details in
-- player_details (111) and the OKU card in oku_verifications (131).
--
-- Ratings live with the federations' records: fide_id points at fide_players,
-- and (national_rating_id, national_rating_country) at national_players. The
-- constraint trigger trg_players_has_details (every player has a
-- player_details row) comes with player_details, which it reads.
-- =============================================================================

CREATE TYPE gender AS ENUM ('male', 'female');

CREATE TABLE players (
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id                 uuid,
  first_name              varchar(255) NOT NULL,
  last_name               varchar(255) NOT NULL,
  gender                  gender,
  nationality             char(2),
  fide_id                 integer,
  national_rating_id      integer,
  national_rating_country char(2),
  avatar_path             varchar(255),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT players_pkey PRIMARY KEY (id),
  CONSTRAINT players_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT players_fide_id_fkey FOREIGN KEY (fide_id)
    REFERENCES fide_players(id) ON DELETE RESTRICT,
  CONSTRAINT players_national_rating_id_national_rating_country_fkey
    FOREIGN KEY (national_rating_id, national_rating_country)
    REFERENCES national_players(id, country) ON DELETE RESTRICT,
  CONSTRAINT uq_players_user_id UNIQUE (user_id),
  CONSTRAINT uq_players_fide_id UNIQUE (fide_id),
  -- A national id is unique within its federation.
  CONSTRAINT uq_players_national_rating
    UNIQUE (national_rating_country, national_rating_id),
  CONSTRAINT chk_players_national_rating_shape
    CHECK ((national_rating_id IS NULL) = (national_rating_country IS NULL)),
  CONSTRAINT chk_players_name_not_blank
    CHECK ((btrim(first_name) <> '') AND (btrim(last_name) <> '')),
  -- ISO 3166-1 alpha-2, upper case (#954). Readers match it as a code, never
  -- by name; the app's country list (src/lib/reference/countries.ts) names it.
  CONSTRAINT chk_players_nationality_iso CHECK (nationality ~ '^[A-Z]{2}$'),
  -- The avatar sits in the player's own folder of the avatars bucket.
  CONSTRAINT chk_players_avatar_path_own_folder
    CHECK ((avatar_path IS NULL) OR (avatar_path ~ (('^players/' || id) || '/[^/]+$')))
);
