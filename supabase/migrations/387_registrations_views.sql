-- =============================================================================
-- registrations: views (#1110)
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
