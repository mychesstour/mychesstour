-- =============================================================================
-- national_ratings (#1081)
-- Monthly national ratings history, keyed by the federation's country and its
-- own player id (#1005); was mcf_ratings. Points at national_players, not
-- players: a rating belongs to the federation's player and can outlive a
-- player's claim to the id. Public data, written only by the service role,
-- and not audited. MCF (Malaysia) is the only federation imported so far
-- (#1007). The newest month per (country, id) is the current rating.
-- =============================================================================

CREATE TABLE national_ratings (
  id         integer NOT NULL,
  country    char(2) NOT NULL,
  month      date NOT NULL,
  rating     smallint,
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT national_ratings_pkey PRIMARY KEY (id, country, month),
  CONSTRAINT national_ratings_id_country_fkey FOREIGN KEY (id, country)
    REFERENCES national_players(id, country) ON DELETE CASCADE,
  CONSTRAINT chk_national_ratings_month_first_day
    CHECK (month = (date_trunc('month', (month)::timestamp))::date),
  CONSTRAINT chk_national_ratings_positive CHECK (rating > 0)
);
