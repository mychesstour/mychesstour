-- =============================================================================
-- players (#1082)
-- A person who plays (#1000): an account holder's player record, or a
-- dependent with no account. Holds only what a public profile shows, so
-- anyone may read it, and public pages read it with the session client.
-- Everything private about the player is elsewhere: personal details in
-- player_details (0035) and the OKU card in oku_verifications (0051).
--
-- Ratings live with the federations' records: fide_id points at fide_players,
-- and a player's national rating ids, one per country, are in
-- player_national_rating_ids. fide_rating_verified says whether the FIDE id was
-- found on FIDE's list under the player's name (#1193): one just registered is
-- valid before it is listed, and the monthly sync sets the flag later.
--
-- mct_id is our own ID (mct_id_counters, #1260). A player gets it when their
-- nationality is first saved and keeps it for good: a corrected nationality
-- doesn't change it, and it is never given to anyone else. It is stored whole
-- because its letters can then differ from the player's nationality.
--
-- The constraint trigger trg_players_has_details (every player has a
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
  mct_id                  varchar(10),
  fide_id                 integer,
  fide_rating_verified    boolean NOT NULL DEFAULT false,
  avatar_path             varchar(255),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT players_pkey PRIMARY KEY (id),
  CONSTRAINT players_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT players_fide_id_fkey FOREIGN KEY (fide_id)
    REFERENCES fide_players(id) ON DELETE RESTRICT,
  CONSTRAINT uq_players_user_id UNIQUE (user_id),
  CONSTRAINT uq_players_mct_id UNIQUE (mct_id),
  CONSTRAINT chk_players_mct_id_shape
    CHECK (mct_id ~ '^[A-Z]{2}[1-9][0-9]{7}$' AND right(mct_id, 8)::integer >= 10000001),
  CONSTRAINT chk_players_fide_rating_verified_has_id
    CHECK (fide_id IS NOT NULL OR NOT fide_rating_verified),
  CONSTRAINT chk_players_name_not_blank
    CHECK ((btrim(first_name) <> '') AND (btrim(last_name) <> '')),
  -- ISO 3166-1 alpha-2, upper case (#954). Readers match it as a code, never
  -- by name; the app's country list (src/lib/reference/countries.ts) names it.
  CONSTRAINT chk_players_nationality_iso CHECK (nationality ~ '^[A-Z]{2}$'),
  -- The avatar sits in the player's own folder of the avatars bucket.
  CONSTRAINT chk_players_avatar_path_own_folder
    CHECK ((avatar_path IS NULL) OR (avatar_path ~ (('^players/' || id) || '/[^/]+$')))
);

-- An id is unique only once verified: a mistyped number must not stop its real
-- owner from adding it.
CREATE UNIQUE INDEX uq_players_fide_id
  ON players (fide_id)
  WHERE fide_rating_verified;
