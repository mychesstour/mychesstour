-- =============================================================================
-- account_handover (#1090)
-- A guardian handing a dependent's record over to the player (#720). One row
-- per attempt; server-only, so RLS with no policies. Replaces account_claims.
-- sent_at is the first send and never changes; a resend issues a new token
-- and moves expires_at forward (72 hours after the last send).
-- start_account_handover and accept_account_handover (0069) start and accept
-- one, each in one transaction.
-- auth_user_id is the auth user the claim was bound to on acceptance; the
-- doc gives it no foreign key, so the record of the handover survives that
-- account.
-- =============================================================================

CREATE TABLE account_handover (
  id                  integer GENERATED ALWAYS AS IDENTITY,
  dependent_player_id uuid NOT NULL,
  guardian_user_id    uuid NOT NULL,
  target_email        varchar(255) NOT NULL,
  token_hash          char(64) NOT NULL,
  status              invitation_status NOT NULL DEFAULT 'pending',
  sent_at             timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  responded_at        timestamptz,
  revoked_at          timestamptz,
  auth_user_id        uuid,

  CONSTRAINT account_handover_pkey PRIMARY KEY (id),
  CONSTRAINT account_handover_dependent_player_id_fkey FOREIGN KEY (dependent_player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT account_handover_guardian_user_id_fkey FOREIGN KEY (guardian_user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT uq_account_handover_token_hash UNIQUE (token_hash),
  CONSTRAINT chk_account_handover_accepted
    CHECK ((status = 'accepted') = (auth_user_id IS NOT NULL)),
  CONSTRAINT chk_account_handover_responded
    CHECK ((status IN ('accepted', 'declined')) = (responded_at IS NOT NULL)),
  CONSTRAINT chk_account_handover_email_lower CHECK (target_email = lower(target_email)),
  CONSTRAINT chk_account_handover_expires_after_sent CHECK (expires_at > sent_at),
  CONSTRAINT chk_account_handover_revoked
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

-- At most one pending handover per dependent, and per mailbox.
CREATE UNIQUE INDEX uq_account_handover_one_pending
  ON account_handover (dependent_player_id)
  WHERE status = 'pending';
CREATE UNIQUE INDEX uq_account_handover_pending_target_email
  ON account_handover (canonical_email(target_email))
  WHERE status = 'pending';
