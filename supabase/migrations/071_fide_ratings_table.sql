-- =============================================================================
-- fide_ratings (#1079)
-- Monthly FIDE ratings history, keyed by FIDE id (#1005). Points at
-- fide_players, not players: a rating belongs to the federation's player and
-- can outlive a player's claim to the id. Public data, written only by the
-- service role, and not audited. The sync (through Lichess, #767) gets current
-- ratings with no rating-list period, so month is the Malaysia month the sync
-- ran in: a second sync in the same month overwrites that row, and the next
-- month adds one. The newest month per id is the current rating.
-- =============================================================================

CREATE TABLE fide_ratings (
  id         integer NOT NULL,
  month      date NOT NULL,
  standard   smallint,
  rapid      smallint,
  blitz      smallint,
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fide_ratings_pkey PRIMARY KEY (id, month),
  CONSTRAINT fide_ratings_id_fkey FOREIGN KEY (id)
    REFERENCES fide_players(id) ON DELETE CASCADE,
  CONSTRAINT chk_fide_ratings_month_first_day
    CHECK (month = (date_trunc('month', (month)::timestamp))::date),
  CONSTRAINT chk_fide_ratings_positive
    CHECK ((standard > 0) AND (rapid > 0) AND (blitz > 0))
);
