-- =============================================================================
-- organizer_agreement_acceptances (#1094)
-- Append-only record of which Organizer Agreement version an organization
-- accepted, and who accepted it for the organization (ADR 0010): in the
-- application, then again for each new version. Kept off organizations,
-- which is publicly readable, and appended rather than overwritten, so the
-- version in force for a past payout or claw-back stays answerable. Written
-- server-side only; version comes from legal.ts. The money functions refuse
-- to move money unless a row exists for the organization at
-- current_organizer_agreement_version(). guard_append_only (0048) refuses
-- edits, and deletes other than a purge's, so the rows are their own history and aren't audited.
-- =============================================================================

CREATE TABLE organizer_agreement_acceptances (
  id              integer GENERATED ALWAYS AS IDENTITY,
  organization_id uuid NOT NULL,
  version         varchar(20) NOT NULL,
  accepted_by     uuid,
  accepted_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT organizer_agreement_acceptances_pkey PRIMARY KEY (id),
  CONSTRAINT organizer_agreement_acceptances_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organizer_agreement_acceptances_accepted_by_fkey FOREIGN KEY (accepted_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_organizer_agreement_acceptances_version UNIQUE (organization_id, version),
  CONSTRAINT chk_organizer_agreement_acceptances_version_iso
    CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);
