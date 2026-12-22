-- =============================================================================
-- tournament_details (#1103)
-- The private part of a tournament, one row per tournament, created with the
-- tournaments row by create_tournament_details (a PostgREST client can't put
-- two inserts in one transaction); trg_tournaments_has_details checks it.
-- Readable by the organizing organization's staff (tournament.read), the
-- nominated beneficiary's staff (payout.beneficiary.respond, with the payout
-- functions), and platform admins. Written server-side only:
-- fix_tournament_commission_rate fixes the commission terms when the
-- tournament leaves draft, publishing sets published_by, and the nomination
-- functions set the beneficiary. A beneficiary organization that is deleted
-- goes back to NULL (the payout goes to the organizer); its accepted_at is
-- kept as history.
-- =============================================================================

CREATE TABLE tournament_details (
  tournament_id               uuid NOT NULL,
  commission_rate             numeric(4,2),
  commission_min_cents        integer,
  published_by                uuid,
  beneficiary_organization_id uuid,
  beneficiary_accepted_at     timestamptz,

  CONSTRAINT tournament_details_pkey PRIMARY KEY (tournament_id),
  CONSTRAINT tournament_details_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  CONSTRAINT tournament_details_beneficiary_organization_id_fkey FOREIGN KEY (beneficiary_organization_id)
    REFERENCES organizations(id) ON DELETE SET NULL,
  CONSTRAINT tournament_details_published_by_fkey FOREIGN KEY (published_by)
    REFERENCES users(id) ON DELETE SET NULL,
  -- numeric(4,2) caps it at 99.99.
  CONSTRAINT chk_tournament_details_commission_rate CHECK (commission_rate >= 0),
  CONSTRAINT chk_tournament_details_commission_min_cents CHECK (commission_min_cents >= 0),
  CONSTRAINT chk_tournament_details_commission_shape
    CHECK ((commission_rate IS NULL) = (commission_min_cents IS NULL))
);
