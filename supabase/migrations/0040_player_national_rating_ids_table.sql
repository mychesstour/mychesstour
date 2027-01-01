-- =============================================================================
-- player_national_rating_ids (#1247)
-- A player's national rating ids, one per country: a player can belong to
-- several national federations, each with its own id and rating. A
-- national-rated tournament uses the id and rating of its venue's country. It's
-- called a national rating id throughout, because "national id" can be read as
-- an identity card number.
--
-- verified says whether the id was found on the federation's published list
-- under the player's name (#1192): a player who has just joined has a valid id
-- before it is listed, and the monthly import sets the flag later.
-- national_players holds only what a federation published, so there is no
-- foreign key to it; the app and verify_national_rating_ids check the list.
--
-- updated_at is when the id was last changed or verified. Of two players with
-- the same unverified id, the older row gets it (verify_national_rating_ids).
-- =============================================================================

CREATE TABLE player_national_rating_ids (
  player_id          uuid NOT NULL,
  country            char(2) NOT NULL,
  national_rating_id integer NOT NULL,
  verified           boolean NOT NULL DEFAULT false,
  updated_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT player_national_rating_ids_pkey PRIMARY KEY (player_id, country),
  CONSTRAINT player_national_rating_ids_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT chk_player_national_rating_ids_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_player_national_rating_ids_national_rating_id_positive CHECK (national_rating_id > 0)
);

-- An id is unique in its country once verified: a mistyped number must not stop
-- its real owner from adding it.
CREATE UNIQUE INDEX uq_player_national_rating_ids_verified
  ON player_national_rating_ids (country, national_rating_id)
  WHERE verified;
