-- =============================================================================
-- sensitive_data_consents (#1086)
-- Record of explicit consent for health (OKU) data (#451), one row per grant.
-- A new grant adds a row. Withdrawing doesn't add a row: it sets
-- withdrawn_at, withdrawn_by and withdrawn_on_behalf_basis on the current
-- grant, which is the only change a row takes. The newest row per player and
-- category is the current position: consent is held while its withdrawn_at is
-- NULL. Withdrawing health consent deletes the player's OKU card in the same
-- transaction.
--
-- on_behalf_basis is NULL exactly when player_id is granted_by's own player,
-- and withdrawn_on_behalf_basis exactly when it is withdrawn_by's own player.
-- Those read players, so a trigger checks them (0055).
-- =============================================================================

CREATE TYPE sensitive_data_category AS ENUM ('health');

CREATE TABLE sensitive_data_consents (
  id                        integer GENERATED ALWAYS AS IDENTITY,
  player_id                 uuid NOT NULL,
  category                  sensitive_data_category NOT NULL,
  version                   varchar(20) NOT NULL,
  granted_by                uuid,
  on_behalf_basis           guardianship_basis,
  created_at                timestamptz NOT NULL DEFAULT now(),
  withdrawn_at              timestamptz,
  withdrawn_by              uuid,
  withdrawn_on_behalf_basis guardianship_basis,

  CONSTRAINT sensitive_data_consents_pkey PRIMARY KEY (id),
  CONSTRAINT sensitive_data_consents_granted_by_fkey FOREIGN KEY (granted_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT sensitive_data_consents_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT sensitive_data_consents_withdrawn_by_fkey FOREIGN KEY (withdrawn_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_sensitive_data_consents_withdrawn_after_created
    CHECK ((withdrawn_at IS NULL) OR (withdrawn_at >= created_at)),
  CONSTRAINT chk_sensitive_data_consents_withdrawn_by
    CHECK ((withdrawn_by IS NULL) OR (withdrawn_at IS NOT NULL)),
  CONSTRAINT chk_sensitive_data_consents_withdrawn_basis
    CHECK ((withdrawn_on_behalf_basis IS NULL) OR (withdrawn_at IS NOT NULL))
);
