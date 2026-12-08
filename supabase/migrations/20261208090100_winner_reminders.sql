-- =============================================================================
-- Winner reminders (#832).
--
-- Nothing told an organizer when it was time to enter a tournament's winners,
-- and a platform-distributed prize pool (#523) can't pay anyone until they do.
--
--   tournaments_awaiting_winners(organization)  published tournaments that
--     declare at least one prize, have no cancellation under review, have at
--     least one confirmed player, are inside the window record_tournament_winner
--     allows (from the last day of play to 30 days after it, venue timezone),
--     and have no winner yet: no tournament_winners row and no live prize
--     award (one not rejected, withdrawn or failed). A NULL organization means
--     every organization. The organization dashboard's prompt reads it.
--
--   winner_reminders  which reminder went out for which tournament:
--     first   the day after the last day of play
--     second  7 or more days after the first (p_second_after_days), if the
--             winners are still missing
--     Then no more. Service role only.
--
--   claim_winner_reminders(p_second_after_days)  records and returns the
--     reminders due now, from the day after the last day of play. A reminder
--     is recorded before it is sent, so a rerun never sends it twice; a send
--     that fails isn't retried (the dashboard prompt is still there).
-- =============================================================================

CREATE TYPE winner_reminder_stage AS ENUM ('first', 'second');

CREATE TABLE winner_reminders (
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  stage         winner_reminder_stage NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tournament_id, stage)
);

COMMENT ON TABLE winner_reminders IS
  'Winner reminder emails sent to organizers (#832), one row per tournament and stage. Written only by claim_winner_reminders.';

ALTER TABLE winner_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON winner_reminders FROM anon, authenticated;

-- =============================================
-- DECLARES PRIZES
-- Whether the prizes document names at least one prize record_tournament_winner
-- accepts: a named category with a place, or a named special prize.
-- =============================================
CREATE OR REPLACE FUNCTION declares_prizes(p_prizes jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_prizes->'categories') = 'array'
                THEN p_prizes->'categories' ELSE '[]'::jsonb END) c,
         jsonb_array_elements(
           CASE WHEN jsonb_typeof(c->'entries') = 'array'
                THEN c->'entries' ELSE '[]'::jsonb END) e
    WHERE btrim(COALESCE(c->>'name', '')) <> ''
      AND btrim(COALESCE(e->>'place', '')) <> ''
  ) OR EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_prizes->'special') = 'array'
                THEN p_prizes->'special' ELSE '[]'::jsonb END) s
    WHERE btrim(COALESCE(s->>'name', '')) <> ''
  );
$$;

-- =============================================
-- TOURNAMENTS AWAITING WINNERS
-- =============================================
CREATE OR REPLACE FUNCTION tournaments_awaiting_winners(p_organization_id uuid)
RETURNS TABLE (
  tournament_id   uuid,
  organization_id uuid,
  name            text,
  end_date        date,
  venue_today     date,
  distribution    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id,
         t.organization_id,
         t.name::text,
         t.end_date,
         (now() AT TIME ZONE t.timezone)::date,
         COALESCE(t.prizes->>'distribution', 'organizer')
    FROM tournaments t
   WHERE t.status = 'published'
     AND (p_organization_id IS NULL OR t.organization_id = p_organization_id)
     AND (now() AT TIME ZONE t.timezone)::date BETWEEN t.end_date AND t.end_date + 30
     AND declares_prizes(t.prizes)
     AND NOT EXISTS (
       SELECT 1 FROM tournament_cancellation_requests c
        WHERE c.tournament_id = t.id AND c.status = 'pending'
     )
     AND EXISTS (
       SELECT 1 FROM registrations r
        WHERE r.tournament_id = t.id AND r.status = 'confirmed'
     )
     AND NOT EXISTS (SELECT 1 FROM tournament_winners w WHERE w.tournament_id = t.id)
     AND NOT EXISTS (
       SELECT 1 FROM prize_awards a
        WHERE a.tournament_id = t.id AND a.approval <> 'rejected' AND a.status <> 'failed'
     )
   ORDER BY t.end_date, t.name;
$$;

-- =============================================
-- CLAIM WINNER REMINDERS
-- =============================================
CREATE OR REPLACE FUNCTION claim_winner_reminders(p_second_after_days integer)
RETURNS TABLE (
  stage           winner_reminder_stage,
  tournament_id   uuid,
  organization_id uuid,
  name            text,
  end_date        date,
  distribution    text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_second_after_days IS NULL OR p_second_after_days < 1 THEN
    RAISE EXCEPTION 'p_second_after_days must be at least 1' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT a.*,
           CASE
             WHEN NOT EXISTS (
               SELECT 1 FROM winner_reminders r
                WHERE r.tournament_id = a.tournament_id AND r.stage = 'first'
             ) THEN 'first'
             WHEN EXISTS (
               SELECT 1 FROM winner_reminders r
                WHERE r.tournament_id = a.tournament_id AND r.stage = 'first'
                  AND r.sent_at <= now() - make_interval(days => p_second_after_days)
             ) THEN 'second'
           END::winner_reminder_stage AS due_stage
      FROM tournaments_awaiting_winners(NULL) a
     WHERE a.venue_today > a.end_date
  ),
  recorded AS (
    INSERT INTO winner_reminders (tournament_id, stage)
    SELECT d.tournament_id, d.due_stage FROM due d WHERE d.due_stage IS NOT NULL
    ON CONFLICT DO NOTHING
    RETURNING winner_reminders.tournament_id, winner_reminders.stage
  )
  SELECT r.stage, d.tournament_id, d.organization_id, d.name, d.end_date, d.distribution
    FROM recorded r
    JOIN due d ON d.tournament_id = r.tournament_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION tournaments_awaiting_winners FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_winner_reminders FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tournaments_awaiting_winners TO service_role;
GRANT EXECUTE ON FUNCTION claim_winner_reminders TO service_role;
