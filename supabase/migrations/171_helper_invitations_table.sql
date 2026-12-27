-- =============================================================================
-- helper_invitations (#1089)
-- A player inviting a carer to help them (#719); accepting creates an
-- authorised guardianship (player_invite). sent_at is when it was first sent
-- and never changes; a resend issues a new token and moves expires_at
-- forward (72 hours after the last send). responded_at is the helper's
-- accept or decline, revoked_at the player's withdrawal.
-- =============================================================================

CREATE TYPE invitation_status AS ENUM ('pending', 'accepted', 'declined', 'revoked');

CREATE TABLE helper_invitations (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  player_user_id  uuid NOT NULL,
  target_email    varchar(255) NOT NULL,
  relationship    guardianship_relationship NOT NULL,
  token_hash      char(64) NOT NULL,
  status          invitation_status NOT NULL DEFAULT 'pending',
  sent_at         timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  responded_at    timestamptz,
  revoked_at      timestamptz,
  guardianship_id uuid,

  CONSTRAINT helper_invitations_pkey PRIMARY KEY (id),
  CONSTRAINT helper_invitations_guardianship_id_fkey FOREIGN KEY (guardianship_id)
    REFERENCES guardianships(id) ON DELETE CASCADE,
  CONSTRAINT helper_invitations_player_user_id_fkey FOREIGN KEY (player_user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT uq_helper_invitations_token_hash UNIQUE (token_hash),
  CONSTRAINT chk_helper_invitations_accepted_links_guardianship
    CHECK ((status = 'accepted') = (guardianship_id IS NOT NULL)),
  CONSTRAINT chk_helper_invitations_email_lower CHECK (target_email = lower(target_email)),
  CONSTRAINT chk_helper_invitations_expires_after_sent CHECK (expires_at > sent_at),
  CONSTRAINT chk_helper_invitations_relationship CHECK (relationship <> 'legal_guardian'),
  CONSTRAINT chk_helper_invitations_responded
    CHECK ((status IN ('accepted', 'declined')) = (responded_at IS NOT NULL)),
  CONSTRAINT chk_helper_invitations_revoked
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

-- One pending invitation per player and mailbox: two spellings of one
-- address count as one.
CREATE UNIQUE INDEX uq_helper_invitations_one_pending
  ON helper_invitations (player_user_id, canonical_email(target_email))
  WHERE status = 'pending';
