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

-- Published tournaments still waiting for winners (#832), for the
-- organization dashboard's prompt and the winner-entry reminders: they
-- declare a prize, have no cancellation under review, have a confirmed
-- player, are inside the window record_tournament_winner allows (from the
-- last day of play until results_final_on, venue date), and have no winner
-- recorded yet. A NULL organization means every organization.
-- The old distribution column is gone: organizers pay winners.
CREATE FUNCTION tournaments_awaiting_winners(p_organization_id uuid)
RETURNS TABLE (
  tournament_id   uuid,
  organization_id uuid,
  name            text,
  end_date        date,
  venue_today     date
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
         (now() AT TIME ZONE t.timezone)::date
    FROM tournaments t
   WHERE t.status = 'published'
     AND (p_organization_id IS NULL OR t.organization_id = p_organization_id)
     AND (now() AT TIME ZONE t.timezone)::date >= t.end_date
     AND (now() AT TIME ZONE t.timezone)::date < results_final_on(t.end_date)
     AND declares_prizes(t.id)
     AND NOT EXISTS (
       SELECT 1 FROM tournament_cancellation_requests c
        WHERE c.tournament_id = t.id AND c.status = 'pending'
     )
     AND EXISTS (
       SELECT 1 FROM registrations r
        WHERE r.tournament_id = t.id AND r.status = 'confirmed'
     )
     AND NOT EXISTS (
       SELECT 1 FROM tournament_prizes p
        WHERE p.tournament_id = t.id AND p.winner IS NOT NULL
     )
   ORDER BY t.end_date, t.name;
$$;

REVOKE EXECUTE ON FUNCTION tournaments_awaiting_winners(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tournaments_awaiting_winners(uuid) TO service_role;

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

-- Confirmed-participant counts for many tournaments at once (tournament list
-- API).
CREATE FUNCTION get_participant_counts(tournament_ids uuid[])
RETURNS TABLE (tournament_id uuid, count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tournament_id, COUNT(*)
  FROM registrations
  WHERE tournament_id = ANY(tournament_ids)
    AND status = 'confirmed'
  GROUP BY tournament_id;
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
