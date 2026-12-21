-- =============================================================================
-- tournament_reschedule_requests (#1109)
-- An organizer's request to move a paid tournament's dates (#592); approval
-- (review_tournament_reschedule, with ledger, #1119) moves the dates and
-- opens a keep-or-refund choice for players until choice_deadline. A
-- tournament has at most one request that isn't rejected: no new request
-- while one is pending, and a tournament is rescheduled at most once.
-- =============================================================================

CREATE TABLE tournament_reschedule_requests (
  id              integer GENERATED ALWAYS AS IDENTITY,
  tournament_id   uuid NOT NULL,
  old_start_date  date NOT NULL,
  old_end_date    date NOT NULL,
  new_start_date  date NOT NULL,
  new_end_date    date NOT NULL,
  requested_by    uuid,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  reason          text NOT NULL,
  reviewed_by     uuid,
  reviewed_at     timestamptz,
  review_note     text,
  choice_deadline timestamptz,
  status          approval_status NOT NULL DEFAULT 'pending',

  CONSTRAINT tournament_reschedule_requests_pkey PRIMARY KEY (id),
  CONSTRAINT tournament_reschedule_requests_requested_by_fkey FOREIGN KEY (requested_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT tournament_reschedule_requests_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT tournament_reschedule_requests_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournament_reschedule_requests_choice_deadline
    CHECK ((status = 'approved') = (choice_deadline IS NOT NULL)),
  CONSTRAINT chk_tournament_reschedule_requests_moves
    CHECK ((new_start_date <> old_start_date) OR (new_end_date <> old_end_date)),
  CONSTRAINT chk_tournament_reschedule_requests_new_dates_order CHECK (new_end_date >= new_start_date),
  CONSTRAINT chk_tournament_reschedule_requests_old_dates_order CHECK (old_end_date >= old_start_date),
  CONSTRAINT chk_tournament_reschedule_requests_reason CHECK (btrim(reason) <> ''),
  CONSTRAINT chk_tournament_reschedule_requests_review_note
    CHECK (((status <> 'rejected') OR (review_note IS NOT NULL))
           AND ((status <> 'pending') OR (review_note IS NULL))),
  CONSTRAINT chk_tournament_reschedule_requests_review_shape
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT chk_tournament_reschedule_requests_reviewed_at
    CHECK ((reviewed_at IS NULL) OR (reviewed_at >= requested_at)),
  CONSTRAINT chk_tournament_reschedule_requests_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL))
);

CREATE UNIQUE INDEX uq_tournament_reschedule_requests_not_rejected
  ON tournament_reschedule_requests (tournament_id)
  WHERE status IN ('pending', 'approved');
