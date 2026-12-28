-- =============================================================================
-- 511 — Remind admins of a request still waiting for review (#1186)
--
-- Admins are emailed when a cancellation or new-dates request is filed, then
-- 3 days and 1 day before the start while it is pending. One row per request
-- and reminder makes each go out once, however often the job runs. The key is
-- the request and not the tournament: an organizer may ask again after a
-- rejection.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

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

-- Only the daily job reads or writes it, through the function below: RLS with
-- no policies, so clients see nothing.
ALTER TABLE tournament_request_reminders ENABLE ROW LEVEL SECURITY;

-- Records and returns the reminders due now, by the date at the venue:
-- 'three_days' from 3 days before the start, 'one_day' on the day before it. A
-- request filed on or after a reminder's day skips it: admins have just been
-- emailed about it. A run missed 3 days before is made up the next day.
CREATE FUNCTION claim_tournament_request_reminders()
RETURNS TABLE (
  kind       tournament_request_kind,
  request_id integer,
  stage      tournament_request_reminder_stage
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH requests AS (
    SELECT c.id AS cancellation_id, NULL::integer AS reschedule_id, c.tournament_id, c.requested_at
    FROM tournament_cancellation_requests c
    WHERE c.status = 'pending'
    UNION ALL
    SELECT NULL, q.id, q.tournament_id, q.requested_at
    FROM tournament_reschedule_requests q
    WHERE q.status = 'pending'
  ),
  waiting AS (
    SELECT r.cancellation_id, r.reschedule_id,
           t.start_date - (now() AT TIME ZONE t.timezone)::date          AS days_left,
           t.start_date - (r.requested_at AT TIME ZONE t.timezone)::date AS days_left_when_filed
    FROM requests r
    JOIN tournaments t ON t.id = r.tournament_id
    WHERE t.status = 'published'
  ),
  due AS (
    SELECT w.cancellation_id, w.reschedule_id,
           CASE
             WHEN w.days_left = 1 AND w.days_left_when_filed > 1 THEN 'one_day'
             WHEN w.days_left IN (2, 3) AND w.days_left_when_filed > 3 THEN 'three_days'
           END::tournament_request_reminder_stage AS due_stage
    FROM waiting w
  ),
  recorded AS (
    INSERT INTO tournament_request_reminders (cancellation_request_id, reschedule_request_id, stage)
    SELECT d.cancellation_id, d.reschedule_id, d.due_stage
    FROM due d
    WHERE d.due_stage IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING cancellation_request_id, reschedule_request_id, stage
  )
  SELECT CASE WHEN n.cancellation_request_id IS NOT NULL THEN 'cancellation' ELSE 'reschedule' END::tournament_request_kind,
         COALESCE(n.cancellation_request_id, n.reschedule_request_id),
         n.stage
  FROM recorded n;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_tournament_request_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_tournament_request_reminders() TO service_role;
