-- =============================================================================
-- early_payout_requests (#1116)
-- An organizer's request to be paid part of a tournament's net revenue
-- before the automatic payout, and the platform admin's review of it (was
-- the kind = 'early' rows of payouts). Only an approved request gets a
-- payouts row, the transfer; a failed transfer is retried under the same
-- request, so the request keeps its slot.
--   - At most two per tournament: request_seq is the lowest free slot; a
--     rejected request holds none.
--   - A pending request reserves its amount (available_payout_cents,
--     early_payout_cap).
--   - One in flight: no new request while one is pending, or while an
--     earlier request's transfer is pending or processing
--     (early_payout_problem).
-- =============================================================================

CREATE TABLE early_payout_requests (
  id            integer GENERATED ALWAYS AS IDENTITY,
  tournament_id uuid NOT NULL,
  request_seq   smallint NOT NULL,
  amount_cents  integer NOT NULL,
  reason        text NOT NULL,
  status        approval_status NOT NULL DEFAULT 'pending',
  requested_by  uuid,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  review_note   text,

  CONSTRAINT early_payout_requests_pkey PRIMARY KEY (id),
  CONSTRAINT early_payout_requests_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  CONSTRAINT early_payout_requests_requested_by_fkey FOREIGN KEY (requested_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT early_payout_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_early_payout_requests_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_early_payout_requests_request_seq CHECK (request_seq BETWEEN 1 AND 2),
  CONSTRAINT chk_early_payout_requests_reason CHECK (btrim(reason) <> ''),
  CONSTRAINT chk_early_payout_requests_review_note
    CHECK (((status <> 'rejected') OR (review_note IS NOT NULL))
           AND ((status <> 'pending') OR (review_note IS NULL))),
  CONSTRAINT chk_early_payout_requests_review_shape
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT chk_early_payout_requests_reviewed_at
    CHECK ((reviewed_at IS NULL) OR (reviewed_at >= requested_at)),
  CONSTRAINT chk_early_payout_requests_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL))
);

-- The target of the same-tournament foreign key from payouts.
CREATE UNIQUE INDEX uq_early_payout_requests_id_tournament
  ON early_payout_requests (id, tournament_id);

-- Two slots per tournament.
CREATE UNIQUE INDEX uq_early_payout_requests_seq
  ON early_payout_requests (tournament_id, request_seq)
  WHERE status <> 'rejected';

-- One request awaiting review.
CREATE UNIQUE INDEX uq_early_payout_requests_one_pending
  ON early_payout_requests (tournament_id)
  WHERE status = 'pending';
