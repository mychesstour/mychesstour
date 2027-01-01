-- =============================================================================
-- tournament_request_reminders: functions (#1186)
-- =============================================================================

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

-- Rejects every pending cancellation and new-dates request whose published
-- tournament has started (midnight of its first day, in its own time zone),
-- with a standard note and no reviewer, and returns them, so the daily job can
-- email each organization once. The request is locked before its tournament, the
-- order the two review functions use, and the start is read again under the
-- lock, because an approved reschedule may just have moved it.
-- Neither kind can be approved once the tournament has started, and one left
-- pending would go on holding the organizer's payout and their winners (#1186).
CREATE FUNCTION close_started_tournament_requests()
RETURNS TABLE (
  kind          tournament_request_kind,
  request_id    integer,
  tournament_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  c_note CONSTANT text := 'The tournament started before this request was reviewed.';
  v_due  record;
BEGIN
  FOR v_due IN
    SELECT 'cancellation'::tournament_request_kind AS kind, r.id, r.tournament_id
    FROM tournament_cancellation_requests r
    JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.status = 'pending'
      AND t.status = 'published'
      AND (t.start_date::timestamp AT TIME ZONE t.timezone) <= now()
    UNION ALL
    SELECT 'reschedule'::tournament_request_kind, r.id, r.tournament_id
    FROM tournament_reschedule_requests r
    JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.status = 'pending'
      AND t.status = 'published'
      AND (t.start_date::timestamp AT TIME ZONE t.timezone) <= now()
    ORDER BY 1, 2
  LOOP
    IF v_due.kind = 'cancellation' THEN
      PERFORM 1 FROM tournament_cancellation_requests
      WHERE id = v_due.id AND status = 'pending' FOR UPDATE;
    ELSE
      PERFORM 1 FROM tournament_reschedule_requests
      WHERE id = v_due.id AND status = 'pending' FOR UPDATE;
    END IF;
    CONTINUE WHEN NOT FOUND;

    PERFORM 1 FROM tournaments
    WHERE id = v_due.tournament_id
      AND status = 'published'
      AND (start_date::timestamp AT TIME ZONE timezone) <= now()
    FOR SHARE;
    CONTINUE WHEN NOT FOUND;

    IF v_due.kind = 'cancellation' THEN
      UPDATE tournament_cancellation_requests
      SET status = 'rejected', reviewed_at = now(), review_note = c_note
      WHERE id = v_due.id;
    ELSE
      UPDATE tournament_reschedule_requests
      SET status = 'rejected', reviewed_at = now(), review_note = c_note
      WHERE id = v_due.id;
    END IF;

    kind          := v_due.kind;
    request_id    := v_due.id;
    tournament_id := v_due.tournament_id;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION close_started_tournament_requests() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION close_started_tournament_requests() TO service_role;
