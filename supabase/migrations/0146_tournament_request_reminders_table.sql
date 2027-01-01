-- =============================================================================
-- tournament_request_reminders (#1186)
-- Which reminders of a request still waiting for review were sent. Admins are
-- emailed when a cancellation or new-dates request is filed, then 3 days and
-- 1 day before the start while it is pending. One row per request and reminder
-- makes each go out once, however often the job runs. The key is the request and
-- not the tournament: an organizer may ask again after a rejection.
-- =============================================================================

CREATE TYPE tournament_request_kind AS ENUM ('cancellation', 'reschedule');
CREATE TYPE tournament_request_reminder_stage AS ENUM ('three_days', 'one_day');

CREATE TABLE tournament_request_reminders (
  id                      integer GENERATED ALWAYS AS IDENTITY,
  cancellation_request_id integer,
  reschedule_request_id   integer,
  stage                   tournament_request_reminder_stage NOT NULL,
  sent_at                 timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tournament_request_reminders_pkey PRIMARY KEY (id),
  CONSTRAINT tournament_request_reminders_cancellation_request_id_fkey
    FOREIGN KEY (cancellation_request_id)
    REFERENCES tournament_cancellation_requests(id) ON DELETE CASCADE,
  CONSTRAINT tournament_request_reminders_reschedule_request_id_fkey
    FOREIGN KEY (reschedule_request_id)
    REFERENCES tournament_reschedule_requests(id) ON DELETE CASCADE,
  CONSTRAINT uq_tournament_request_reminders_cancellation
    UNIQUE (cancellation_request_id, stage),
  CONSTRAINT uq_tournament_request_reminders_reschedule
    UNIQUE (reschedule_request_id, stage),
  CONSTRAINT chk_tournament_request_reminders_one_request
    CHECK (num_nonnulls(cancellation_request_id, reschedule_request_id) = 1)
);
