-- =============================================================================
-- oku_verifications (#1085)
-- A player's OKU card and its review. One row per player, overwritten rather
-- than appended because the card is sensitive: a new upload replaces
-- document_path, submitted_by and submitted_at, deletes the old file from the
-- oku-documents bucket, sets status back to pending and clears the review
-- columns. No history of earlier cards is kept. approved unlocks OKU fee
-- tiers.
--
-- The public badge is oku_verified(players) (0058), a PostgREST computed
-- field; the table itself has no public policy, because a row policy would
-- show document_path and the review along with status.
-- =============================================================================

CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected');

CREATE TABLE oku_verifications (
  player_id     uuid NOT NULL,
  status        approval_status NOT NULL DEFAULT 'pending',
  document_path text NOT NULL,
  submitted_by  uuid,
  submitted_at  timestamptz NOT NULL DEFAULT now(),
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  review_note   text,

  CONSTRAINT oku_verifications_pkey PRIMARY KEY (player_id),
  CONSTRAINT oku_verifications_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT oku_verifications_submitted_by_fkey FOREIGN KEY (submitted_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT oku_verifications_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_oku_verifications_review_note
    CHECK (((status <> 'rejected') OR (review_note IS NOT NULL))
       AND ((status <> 'pending') OR (review_note IS NULL))),
  CONSTRAINT chk_oku_verifications_reviewed_at
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_oku_verifications_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)),
  -- The card stays in the player's own oku/ folder.
  CONSTRAINT chk_oku_verifications_document_path_own_folder
    CHECK (document_path ~ (('^players/' || player_id) || '/oku/[^/]+$'))
);
