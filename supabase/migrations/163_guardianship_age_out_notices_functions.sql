-- =============================================================================
-- guardianship_age_out_notices: functions (#1088)
-- =============================================================================

-- Records and returns the upcoming / turned_18 notices due today, in one
-- INSERT ... ON CONFLICT DO NOTHING, so two overlapping runs can't both send
-- one. "Today" is current_date, the server's UTC date.
CREATE FUNCTION claim_guardianship_age_out_notices(
  p_notice_days integer,
  p_grace_days  integer
)
RETURNS TABLE (
  stage               guardianship_age_out_stage,
  guardianship_id     uuid,
  guardian_user_id    uuid,
  dependent_player_id uuid,
  turns_18_on         date,
  access_ends_on      date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := current_date;
BEGIN
  IF p_notice_days IS NULL OR p_notice_days < 0 OR p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'notice and grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT g.id,
           g.guardian_user_id,
           g.dependent_player_id,
           eighteenth_birthday(d.date_of_birth) AS turns_18_on
      FROM guardianships g
      JOIN player_details d ON d.player_id = g.dependent_player_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND eighteenth_birthday(d.date_of_birth) <= v_today + p_notice_days
  ),
  staged AS (
    SELECT du.*,
           CASE WHEN du.turns_18_on <= v_today THEN 'turned_18'
                ELSE 'upcoming' END::guardianship_age_out_stage AS stage
      FROM due du
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT s.id, s.stage FROM staged s
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id,
              guardianship_age_out_notices.stage
  )
  SELECT r.stage, s.id, s.guardian_user_id, s.dependent_player_id, s.turns_18_on,
         s.turns_18_on + p_grace_days
    FROM recorded r
    JOIN staged s ON s.id = r.guardianship_id AND s.stage = r.stage;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_guardianship_age_out_notices(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_guardianship_age_out_notices(integer, integer) TO service_role;
