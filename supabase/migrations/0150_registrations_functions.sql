-- =============================================================================
-- registrations: functions (#1110)
-- =============================================================================

-- A guardian stops acting for a dependent: the guardianship becomes
-- 'revoked' and nothing else changes; the dependent's records, registrations
-- and payments stay as they are.
--   - No active guardianship of that dependent by this guardian raises
--     DEPENDENT_NOT_FOUND, so a stranger learns nothing.
--   - A pending_payment registration raises DEPENDENT_HAS_PENDING_PAYMENT:
--     the checkout in flight should be finished or abandoned first.
--   - Confirmed registrations for tournaments that haven't ended are not
--     cancelled; they are returned so the API can warn about them.
CREATE FUNCTION revoke_dependent(
  p_guardian_user_id    uuid,
  p_dependent_player_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_guardianship uuid;
  v_upcoming     jsonb;
BEGIN
  SELECT id INTO v_guardianship
  FROM guardianships
  WHERE guardian_user_id = p_guardian_user_id
    AND dependent_player_id = p_dependent_player_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEPENDENT_NOT_FOUND: no active dependent with that id on this account'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE player_id = p_dependent_player_id
      AND status = 'pending_payment'
  ) THEN
    RAISE EXCEPTION 'DEPENDENT_HAS_PENDING_PAYMENT: finish or abandon the dependent''s pending checkout first'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'registration_id', r.id,
           'tournament_id', t.id,
           'tournament_name', t.name,
           'start_date', t.start_date
         ) ORDER BY t.start_date, t.name), '[]'::jsonb)
  INTO v_upcoming
  FROM registrations r
  JOIN tournaments t ON t.id = r.tournament_id
  WHERE r.player_id = p_dependent_player_id
    AND r.status = 'confirmed'
    AND t.status <> 'cancelled'
    AND t.end_date >= (now() AT TIME ZONE t.timezone)::date;

  UPDATE guardianships
  SET status = 'revoked',
      revoked_at = now()
  WHERE id = v_guardianship;

  RETURN jsonb_build_object(
    'guardianship_id', v_guardianship,
    'upcoming_registrations', v_upcoming
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION revoke_dependent(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION revoke_dependent(uuid, uuid) TO service_role;

-- INSERT-time capacity trigger: delegates to the shared guard.
CREATE FUNCTION check_tournament_capacity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  PERFORM assert_tournament_capacity(NEW.tournament_id);
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_capacity() FROM PUBLIC, anon, authenticated;

-- The registrations of these tournaments whose entry fee was charged back
-- and hasn't come back. They stay confirmed, as the record of what was paid,
-- but the player isn't eligible to play: the participant list and its export
-- flag them, the starting rank leaves them out and record_tournament_winner
-- refuses them. While the dispute is open the player keeps the seat; dispute_lost
-- (an admin closed it as lost) frees it, so count_taken_seats and
-- get_participant_counts leave those out. A dispute won, even after that,
-- takes the registration off this list. Only the line the registration is
-- confirmed on counts, not a duplicate payment. PL/pgSQL, because payments,
-- chargebacks and ledger come in later files.
CREATE FUNCTION charged_back_registrations(p_tournament_ids uuid[])
RETURNS TABLE (registration_id uuid, dispute_lost boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT r.id, bool_or(c.status = 'lost')
  FROM chargebacks c
  JOIN ledger l        ON l.chargeback_id = c.id AND l.type = 'chargeback'
  JOIN registrations r ON r.current_payment_id = l.payment_id
                      AND r.tournament_id = c.tournament_id
  WHERE c.tournament_id = ANY(p_tournament_ids)
    AND c.status <> 'reversed'
    AND r.status = 'confirmed'
  GROUP BY r.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION charged_back_registrations(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION charged_back_registrations(uuid[]) TO service_role;

-- Published tournaments still waiting for winners (#832), for the
-- organization dashboard's prompt and the winner-entry reminders: they
-- declare a prize, have no cancellation under review, are inside the window
-- record_tournament_winner allows (from the last day of play until
-- results_final_on, venue date), and still have a winner to enter.
-- winners_missing is how many: the prizes with no winner, but no more than
-- the players who could still win one (confirmed, not charged back, without
-- a prize here), because a player wins one prize at most. A NULL
-- organization means every organization.
-- The old distribution column is gone: organizers pay winners.
CREATE FUNCTION tournaments_awaiting_winners(p_organization_id uuid)
RETURNS TABLE (
  tournament_id   uuid,
  organization_id uuid,
  name            text,
  end_date        date,
  venue_today     date,
  winners_missing integer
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
         missing.winners::integer
    FROM tournaments t
   CROSS JOIN LATERAL (
     SELECT LEAST(
       (SELECT count(*) FROM tournament_prizes p
         WHERE p.tournament_id = t.id AND p.winner IS NULL),
       (SELECT count(*) FROM registrations r
         WHERE r.tournament_id = t.id AND r.status = 'confirmed'
           AND NOT EXISTS (
             SELECT 1 FROM tournament_prizes p
              WHERE p.tournament_id = t.id AND p.winner = r.player_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM charged_back_registrations(ARRAY[t.id]) c
              WHERE c.registration_id = r.id
           ))
     ) AS winners
   ) missing
   WHERE t.status = 'published'
     AND (p_organization_id IS NULL OR t.organization_id = p_organization_id)
     AND (now() AT TIME ZONE t.timezone)::date >= t.end_date
     AND (now() AT TIME ZONE t.timezone)::date < results_final_on(t.end_date)
     AND declares_prizes(t.id)
     AND NOT EXISTS (
       SELECT 1 FROM tournament_cancellation_requests c
        WHERE c.tournament_id = t.id AND c.status = 'pending'
     )
     AND missing.winners > 0
   ORDER BY t.end_date, t.name;
$$;

REVOKE EXECUTE ON FUNCTION tournaments_awaiting_winners(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tournaments_awaiting_winners(uuid) TO service_role;

-- Confirmed-participant counts for many tournaments at once (tournament
-- list, tournament page and dashboards), without the seats a lost
-- chargeback freed.
CREATE FUNCTION get_participant_counts(tournament_ids uuid[])
RETURNS TABLE (tournament_id uuid, count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.tournament_id, COUNT(*)
  FROM registrations r
  WHERE r.tournament_id = ANY(tournament_ids)
    AND r.status = 'confirmed'
    AND NOT EXISTS (
      SELECT 1 FROM charged_back_registrations(tournament_ids) c
      WHERE c.registration_id = r.id AND c.dispute_lost
    )
  GROUP BY r.tournament_id;
$$;

-- A withdrawn registration is final (#592). Checkout resumes a cancelled
-- registration row by pointing it at a new payment; doing that to a
-- withdrawn one would hang its refund on the new payment, and the refund
-- sweep would refund the new purchase. The sentinel is checkout's own, so
-- start_checkout's caller maps it to the same "already registered" answer.
CREATE FUNCTION guard_withdrawn_registration()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'withdrawn'
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.current_payment_id IS DISTINCT FROM OLD.current_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_REGISTERED: participant % withdrew from this tournament with a refund', OLD.player_id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_withdrawn_registration() FROM PUBLIC, anon, authenticated;

-- Whether the caller, or someone they act for, has a registration in the
-- tournament, whatever its status. SECURITY DEFINER because the registrations
-- policies read tournaments, and a tournaments policy reading registrations
-- back would recurse.
CREATE FUNCTION participates_in_tournament(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id
      AND (r.player_id = app_player_id()
           OR r.player_id IN (SELECT g.dependent_player_id FROM guardianships g
                              WHERE g.guardian_user_id = (SELECT auth.uid())
                                AND g.status = 'active'))
  );
$$;

REVOKE EXECUTE ON FUNCTION participates_in_tournament(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION participates_in_tournament(uuid) TO authenticated, service_role;

-- The players of a published tournament's starting rank: confirmed, not
-- charged back, account not deleted. Empty until the page would show it:
-- registration has closed, the tournament is full, or the caller is playing or
-- actively acts for a confirmed player (#1233). participates_in_tournament has
-- a similar check but accepts a registration of any status, so it isn't used.
CREATE FUNCTION tournament_starting_list(p_tournament_id uuid)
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
