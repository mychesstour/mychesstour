-- =============================================================================
-- mct_id_counters (#1260)
-- The last number given out per country for players.mct_id. Swiss-Manager skips
-- a player who has no national ID when it imports our participant export, so
-- every player gets an ID of ours, such as MY10000001: the country code of their
-- nationality and a number counted per country. It is 10 characters, the most
-- Swiss-Manager takes. Written only by assign_mct_id (0032).
-- =============================================================================

CREATE TABLE mct_id_counters (
  country     char(2) NOT NULL,
  last_number integer NOT NULL,

  CONSTRAINT mct_id_counters_pkey PRIMARY KEY (country),
  CONSTRAINT chk_mct_id_counters_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_mct_id_counters_last_number CHECK (last_number BETWEEN 10000001 AND 99999999)
);
