-- =============================================================================
-- 510 — Requests nobody reviewed are closed when the tournament starts (#1186)
--
-- Neither a cancellation nor new dates can be approved once the tournament has
-- started, but a request left pending went on holding the organizer's payout
-- and their winners until an admin rejected it by hand.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

CREATE TYPE tournament_request_kind AS ENUM ('cancellation', 'reschedule');

-- Rejects every pending cancellation and new-dates request whose published
-- tournament has started (midnight of its first day, in its own time zone),
-- with a standard note and no reviewer, and returns them, so the daily job can
-- email each organization once. The request is locked before its tournament, the
-- order the two review functions use, and the start is read again under the
-- lock, because an approved reschedule may just have moved it.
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
