-- =============================================================================
-- terms_acceptances (#1084)
-- Append-only record of which Terms of Service version (with the Privacy
-- Policy) was accepted, by whom and for whom (ADR 0010). Accepting a new
-- version adds a row instead of overwriting the last, so the wording in force
-- at any past moment stays answerable. Written server-side only; version comes
-- from legal.ts on the server, never from the request. The newest row per
-- on_behalf player is its current position.
--   - Own Terms: on_behalf is the account holder's own player and
--     on_behalf_basis is NULL (signup, or claiming a handed-over account).
--   - A dependent's Terms: on_behalf is the dependent, accepted by a guardian
--     or helper in the same transaction that creates or reactivates the
--     guardianship; on_behalf_basis is the basis they acted under.
-- That pairing reads players, so a trigger checks it on insert (0049).
-- =============================================================================

CREATE TYPE guardianship_basis AS ENUM ('minor', 'authorised');

CREATE TABLE terms_acceptances (
  id              integer GENERATED ALWAYS AS IDENTITY,
  version         varchar(20) NOT NULL,
  accepted_by     uuid,
  accepted_at     timestamptz NOT NULL DEFAULT now(),
  on_behalf       uuid NOT NULL,
  on_behalf_basis guardianship_basis,

  CONSTRAINT terms_acceptances_pkey PRIMARY KEY (id),
  CONSTRAINT terms_acceptances_accepted_by_fkey FOREIGN KEY (accepted_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT terms_acceptances_on_behalf_fkey FOREIGN KEY (on_behalf)
    REFERENCES players(id) ON DELETE CASCADE,
  -- Each version is accepted once per account for itself, and once per
  -- guardian for each dependent; leading with on_behalf lets it also serve
  -- the newest-row-per-player lookup.
  CONSTRAINT uq_terms_acceptances_version UNIQUE (on_behalf, accepted_by, version),
  CONSTRAINT chk_terms_acceptances_version_iso
    CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);
