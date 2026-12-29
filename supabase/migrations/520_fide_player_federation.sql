-- =============================================================================
-- 520 — The federation FIDE lists a player under (#1234)
--
-- The Swiss-Manager export needs the player's federation, which nationality
-- doesn't settle: a player can be registered with another country's
-- federation, a British one with England, Scotland or Wales, and one from a
-- sanctioned country with FIDE itself (FID). FIDE decides that per player, so
-- it is kept with the rest of FIDE's record.
--
-- NULL until the next lookup or monthly sync of the id. The export then uses
-- the nationality.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE fide_players
  ADD COLUMN federation char(3),
  ADD CONSTRAINT chk_fide_players_federation_format
    CHECK (federation ~ '^[A-Z]{3}$');
