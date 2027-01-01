-- =============================================================================
-- fide_players (#1078)
-- FIDE's record for each FIDE id, one row per id, filled by the Lichess lookup
-- (#767). Public data, written only by the service role, and not audited.
-- It is the parent of players.fide_id and fide_ratings.id, and rows are never
-- deleted: a player can only claim an id that has a row here.
--
-- A NULL name means FIDE hasn't listed the id yet (#1193): saving such an id
-- adds its row here, and an empty fide_ratings row for the month, and the
-- monthly sync fills them in.
--
-- federation is the one FIDE lists the player under, for the Swiss-Manager
-- export (#1234). Nationality doesn't settle it: a player can be registered
-- with another country's federation, a British one with England, Scotland or
-- Wales, and one from a sanctioned country with FIDE itself (FID). NULL until
-- the next lookup or sync of the id; the export then uses the nationality.
-- =============================================================================

CREATE TYPE chess_title AS ENUM ('GM', 'WGM', 'IM', 'WIM', 'FM', 'WFM', 'CM', 'WCM');
CREATE TYPE player_status AS ENUM ('active', 'inactive');

CREATE TABLE fide_players (
  id         integer NOT NULL,
  name       varchar(255),
  title      chess_title,
  federation char(3),
  status     player_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fide_players_pkey PRIMARY KEY (id),
  CONSTRAINT chk_fide_players_id_positive CHECK (id > 0),
  CONSTRAINT chk_fide_players_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT chk_fide_players_federation_format
    CHECK (federation ~ '^[A-Z]{3}$')
);
