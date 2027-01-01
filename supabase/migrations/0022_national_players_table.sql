-- =============================================================================
-- national_players (#1080)
-- A national federation's record for each of its player ids, one row per
-- (id, country), filled by the monthly rating-list import (#1007). Public
-- data, written only by the service role, and not audited. It is the parent
-- of national_ratings.(id, country), and rows are never deleted. It holds only
-- what the federation published: a player can enter an id that isn't here yet,
-- and player_national_rating_ids.verified says whether it was found.
-- =============================================================================

CREATE TABLE national_players (
  id         integer NOT NULL,
  country    char(2) NOT NULL,
  name       varchar(255) NOT NULL,
  status     player_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT national_players_pkey PRIMARY KEY (id, country),
  CONSTRAINT chk_national_players_id_positive CHECK (id > 0),
  CONSTRAINT chk_national_players_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_national_players_name_not_blank CHECK (btrim(name) <> '')
);
