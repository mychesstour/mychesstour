-- =============================================================================
-- tournament_cancellation_requests (#1108)
-- An organizer's request to cancel a published tournament; an admin approves
-- it, which cancels and refunds (review_tournament_cancellation, with
-- refunds, #1114). A tournament has at most one request that isn't
-- rejected: no new request while one is pending or once one is approved.
-- =============================================================================

CREATE TABLE tournament_cancellation_requests (
  id            integer GENERATED ALWAYS AS IDENTITY,
  tournament_id uuid NOT NULL,
  requested_by  uuid,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  reason        text NOT NULL,
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  review_note   text,
  status        approval_status NOT NULL DEFAULT 'pending',

  CONSTRAINT tournament_cancellation_requests_pkey PRIMARY KEY (id),
  CONSTRAINT tournament_cancellation_requests_requested_by_fkey FOREIGN KEY (requested_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT tournament_cancellation_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT tournament_cancellation_requests_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournament_cancellation_requests_reason CHECK (btrim(reason) <> ''),
  CONSTRAINT chk_tournament_cancellation_requests_review_note
    CHECK (((status <> 'rejected') OR (review_note IS NOT NULL))
           AND ((status <> 'pending') OR (review_note IS NULL))),
  CONSTRAINT chk_tournament_cancellation_requests_review_shape
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_tournament_cancellation_requests_reviewed_at
    CHECK ((reviewed_at IS NULL) OR (reviewed_at >= requested_at)),
  CONSTRAINT chk_tournament_cancellation_requests_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL))
);

CREATE UNIQUE INDEX uq_tournament_cancellation_requests_not_rejected
  ON tournament_cancellation_requests (tournament_id)
  WHERE status IN ('pending', 'approved');
