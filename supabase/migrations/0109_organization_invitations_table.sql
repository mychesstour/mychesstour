-- =============================================================================
-- organization_invitations (#1100)
-- An offer of an organization role sent to an email address; nothing is
-- granted until accepted. sent_at is the first send and never changes; a
-- resend issues a new token and moves expires_at forward (30 days after the
-- last send). Expiry is derived from expires_at, not a status. responded_at
-- is the invitee's accept or decline, revoked_at / revoked_by the
-- organization's withdrawal. Server-only: RLS with no policies; the invitee's
-- list comes from pending_organization_invitations_for_user.
-- =============================================================================

CREATE TABLE organization_invitations (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  email           varchar(255) NOT NULL,
  role_id         smallint NOT NULL,
  token_hash      char(64) NOT NULL,
  status          invitation_status NOT NULL DEFAULT 'pending',
  invited_by      uuid,
  sent_at         timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  responded_at    timestamptz,
  revoked_by      uuid,
  revoked_at      timestamptz,

  CONSTRAINT organization_invitations_pkey PRIMARY KEY (id),
  CONSTRAINT organization_invitations_invited_by_fkey FOREIGN KEY (invited_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT organization_invitations_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organization_invitations_revoked_by_fkey FOREIGN KEY (revoked_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT organization_invitations_role_id_fkey FOREIGN KEY (role_id)
    REFERENCES roles(id) ON DELETE RESTRICT,
  CONSTRAINT uq_organization_invitations_token_hash UNIQUE (token_hash),
  CONSTRAINT chk_organization_invitations_email_lower CHECK (email = lower(email)),
  CONSTRAINT chk_organization_invitations_expires_after_sent CHECK (expires_at > sent_at),
  CONSTRAINT chk_organization_invitations_responded
    CHECK ((status IN ('accepted', 'declined')) = (responded_at IS NOT NULL)),
  CONSTRAINT chk_organization_invitations_revoked
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT chk_organization_invitations_revoked_by
    CHECK ((revoked_by IS NULL) OR (revoked_at IS NOT NULL))
);

-- One pending invitation per organization and mailbox.
CREATE UNIQUE INDEX uq_organization_invitations_one_pending
  ON organization_invitations (organization_id, canonical_email(email))
  WHERE status = 'pending';
