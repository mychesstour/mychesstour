-- =============================================================================
-- registrations: views (#1110), and the function that reads one
-- active_registrations: confirmed registrations in tournaments that aren't
-- cancelled, the players who will play. The read for reminders, upcoming
-- lists, pairings and exports, so none of them forgets the tournament's
-- status. security_invoker, so the caller's RLS on registrations (and
-- tournaments) applies.
-- =============================================================================

CREATE VIEW active_registrations
WITH (security_invoker = true)
AS
SELECT r.*
FROM registrations r
JOIN tournaments t ON t.id = r.tournament_id
WHERE r.status = 'confirmed'
  AND t.status <> 'cancelled';

-- What a public profile shows from private tables: an age, never the date of
-- birth, and how many tournaments the player has joined. No row for a player
-- whose account is deleted.
CREATE FUNCTION public_player_facts(p_player_id uuid)
RETURNS TABLE (age integer, tournaments_joined integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT extract(year FROM age((now() AT TIME ZONE 'UTC')::date, d.date_of_birth))::integer,
         (SELECT count(*)::integer FROM active_registrations r WHERE r.player_id = p.id)
  FROM players p
  LEFT JOIN player_details d ON d.player_id = p.id
  WHERE p.id = p_player_id
    AND NOT player_account_is_deleted(p.id);
$$;

REVOKE EXECUTE ON FUNCTION public_player_facts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_player_facts(uuid) TO anon, authenticated, service_role;
