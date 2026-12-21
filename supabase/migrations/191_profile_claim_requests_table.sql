-- =============================================================================
-- profile_claim_requests (#1091)
-- An adult with no guardian asks to claim their old (orphaned) profile; a
-- platform admin reviews it. review_note is required on rejection and shown
-- to the claimant in the rejection email.
-- =============================================================================

CREATE TABLE profile_claim_requests (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  player_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  status      approval_status NOT NULL DEFAULT 'pending',
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  created_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT profile_claim_requests_pkey PRIMARY KEY (id),
  CONSTRAINT profile_claim_requests_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT profile_claim_requests_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT profile_claim_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_profile_claim_requests_review_note
    CHECK (((status <> 'rejected') OR (review_note IS NOT NULL))
           AND ((status <> 'pending') OR (review_note IS NULL))),
  CONSTRAINT chk_profile_claim_requests_reviewed_at
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_profile_claim_requests_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_profile_claim_requests_reviewed_after_created
    CHECK ((reviewed_at IS NULL) OR (reviewed_at >= created_at))
);

-- At most one pending request per player (#1038).
CREATE UNIQUE INDEX uq_profile_claim_requests_one_pending
  ON profile_claim_requests (player_id)
  WHERE status = 'pending';
