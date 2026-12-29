-- =============================================================================
-- 515 — Guardians see the starting rank of a dependent's tournament (#1233)
--
-- While registration is open, tournament_starting_list (383) listed the
-- players only to a confirmed player, so a guardian who entered just their
-- child saw nothing. It now also answers someone who actively acts for a
-- confirmed player. participates_in_tournament has a similar check but accepts
-- a registration of any status, so it isn't used here. The rest of the
-- function is unchanged.
-- =============================================================================

CREATE OR REPLACE FUNCTION tournament_starting_list(p_tournament_id uuid)
RETURNS SETOF players
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.*
  FROM tournaments t
  JOIN registrations r ON r.tournament_id = t.id AND r.status = 'confirmed'
  JOIN players p ON p.id = r.player_id
  WHERE t.id = p_tournament_id
    AND t.status = 'published'
    AND (
      now() >= COALESCE(t.registration_closed_at, t.registration_deadline)
      OR (SELECT c.count FROM get_participant_counts(ARRAY[p_tournament_id]) c) >= t.max_participants
      OR EXISTS (SELECT 1 FROM registrations own
                 WHERE own.tournament_id = t.id
                   AND (own.player_id = app_player_id()
                        OR own.player_id IN (SELECT g.dependent_player_id FROM guardianships g
                                             WHERE g.guardian_user_id = (SELECT auth.uid())
                                               AND g.status = 'active'))
                   AND own.status = 'confirmed')
    )
    AND NOT player_account_is_deleted(p.id)
    AND NOT EXISTS (SELECT 1 FROM charged_back_registrations(ARRAY[p_tournament_id]) c
                    WHERE c.registration_id = r.id);
$$;

REVOKE EXECUTE ON FUNCTION tournament_starting_list(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tournament_starting_list(uuid) TO anon, authenticated, service_role;
