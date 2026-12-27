-- =============================================================================
-- fide_players (#1078)
-- FIDE's record for each FIDE id, one row per id, filled by the Lichess lookup
-- (#767). Public data, written only by the service role, and not audited.
-- It is the parent of players.fide_id and fide_ratings.id, and rows are never
-- deleted: a player can only claim an id that has a row here.
-- =============================================================================

CREATE TYPE chess_title AS ENUM ('GM', 'WGM', 'IM', 'WIM', 'FM', 'WFM', 'CM', 'WCM');
CREATE TYPE player_status AS ENUM ('active', 'inactive');

CREATE TABLE fide_players (
  id         integer NOT NULL,
  name       varchar(255) NOT NULL,
  title      chess_title,
  status     player_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fide_players_pkey PRIMARY KEY (id),
  CONSTRAINT chk_fide_players_id_positive CHECK (id > 0),
  CONSTRAINT chk_fide_players_name_not_blank CHECK (btrim(name) <> '')
);
