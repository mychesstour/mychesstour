-- =============================================================================
-- Retry guardian age-out emails that fail to send (#964).
--
-- guardianship_age_out_notices records each notice before its email goes out,
-- so two overlapping runs can't both send it. A failed send used to be only
-- logged, which made every notice at most once: a guardian could miss it.
-- Now the daily job (src/services/guardianship/age-out.ts) deletes the notice
-- row when one of its emails fails, so the next run sends it again: at least
-- once. Deleting the row is enough for the upcoming and turned_18 stages,
-- because claim_guardianship_age_out_notices picks up any active minor
-- guardianship in its window that has no row for the stage.
--
-- The ended stage needs this migration. end_aged_out_minor_guardianships only
-- looks at active guardianships, and the one whose ended email failed is
-- already revoked. It now also returns, with its ended row recorded again, a
-- revoked minor guardianship that has no ended row, whose grace period is
-- over, and that was revoked on or after the day the grace period ended. A
-- guardianship revoked by hand while the player was still a minor or in grace
-- doesn't match, so it never gets an ended notice.
-- Every guardianship this function revoked so far has its ended row (the row
-- is written in the same transaction), so nothing old is picked up.
--
-- winner_reminders stays at most once: the organizer dashboard prompt covers a
-- missed reminder.
-- =============================================================================

CREATE OR REPLACE FUNCTION end_aged_out_minor_guardianships(p_grace_days integer)
RETURNS TABLE (
  guardianship_id   uuid,
  guardian_user_id  uuid,
  dependent_user_id uuid,
  turns_18_on       date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_row   record;
BEGIN
  IF p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  FOR v_row IN
    SELECT g.id, g.guardian_user_id, g.dependent_user_id,
           (p.date_of_birth + interval '18 years')::date AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.user_id = g.dependent_user_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND (p.date_of_birth + interval '18 years')::date + p_grace_days <= v_today
     ORDER BY g.id
  LOOP
    PERFORM 1 FROM account_claims c
      WHERE c.dependent_user_id = v_row.dependent_user_id
        AND c.status = 'pending'
        AND c.expires_at > now()
      FOR UPDATE;
    CONTINUE WHEN FOUND;

    UPDATE guardianships g
       SET status = 'revoked', revoked_at = now()
     WHERE g.id = v_row.id AND g.status = 'active';
    CONTINUE WHEN NOT FOUND;

    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
      VALUES (v_row.id, 'ended')
      ON CONFLICT DO NOTHING;

    guardianship_id   := v_row.id;
    guardian_user_id  := v_row.guardian_user_id;
    dependent_user_id := v_row.dependent_user_id;
    turns_18_on       := v_row.turns_18_on;
    RETURN NEXT;
  END LOOP;

  RETURN QUERY
  WITH retry AS (
    SELECT g.id, g.guardian_user_id, g.dependent_user_id,
           (p.date_of_birth + interval '18 years')::date AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.user_id = g.dependent_user_id
     WHERE g.status = 'revoked'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND (p.date_of_birth + interval '18 years')::date + p_grace_days <= v_today
       AND (g.revoked_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date
           >= (p.date_of_birth + interval '18 years')::date + p_grace_days
       AND NOT EXISTS (
         SELECT 1 FROM guardianship_age_out_notices n
          WHERE n.guardianship_id = g.id AND n.stage = 'ended'
       )
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT r.id, 'ended' FROM retry r
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id
  )
  SELECT r.id, r.guardian_user_id, r.dependent_user_id, r.turns_18_on
    FROM recorded rec
    JOIN retry r ON r.id = rec.guardianship_id;
END;
$$;
