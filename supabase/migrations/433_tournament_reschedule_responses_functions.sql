-- =============================================================================
-- tournament_reschedule_responses: functions (#1115)
-- =============================================================================

-- A player keeps their place or takes a refund after an approved reschedule,
-- until the request's choice_deadline. The actor is the player, or a
-- guardian or helper with an active guardianship. A refund choice is final:
-- it queues a refund pinned to the registration's paid line, and the
-- registration becomes withdrawn (guard_withdrawn_registration keeps it so).
-- Refusals are P0001 'RESCHEDULE_CHOICE_FORBIDDEN' or
-- 'RESCHEDULE_CHOICE_CLOSED: <code>'; no open response is P0002.
CREATE FUNCTION choose_reschedule_option(
  p_registration_id uuid,
  p_actor_id        uuid,
  p_choice          reschedule_choice
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_response     tournament_reschedule_responses;
  v_request      tournament_reschedule_requests;
  v_registration registrations;
  v_status       tournament_status;
  v_payment_id   bigint;
  v_refund_id    integer;
  v_now          timestamptz := now();
BEGIN
  IF p_choice IS NULL THEN
    RAISE EXCEPTION 'a choice is required' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_response
  FROM tournament_reschedule_responses c
  JOIN tournament_reschedule_requests q ON q.id = c.request_id
  WHERE c.registration_id = p_registration_id
    AND q.status = 'approved'
  ORDER BY q.reviewed_at DESC
  LIMIT 1
  FOR UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reschedule response for registration %', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request FROM tournament_reschedule_requests WHERE id = v_response.request_id;
  SELECT * INTO v_registration FROM registrations WHERE id = p_registration_id FOR UPDATE;

  IF p_actor_id IS NULL OR NOT (
    p_actor_id = (SELECT user_id FROM players WHERE id = v_registration.player_id)
    OR EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.guardian_user_id = p_actor_id
        AND g.dependent_player_id = v_registration.player_id
        AND g.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  IF v_response.choice = 'refund' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: already_refunded' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.choice_deadline <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: deadline_passed' USING ERRCODE = 'P0001';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_registration.tournament_id;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_registration.status <> 'confirmed' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
  END IF;

  IF p_choice = 'refund' THEN
    SELECT p.id INTO v_payment_id
    FROM payments p
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE p.id = v_registration.current_payment_id
      AND c.status = 'paid'
      AND p.gross_amount_cents > 0;
    IF v_payment_id IS NULL THEN
      RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: nothing_to_refund' USING ERRCODE = 'P0001';
    END IF;
    IF is_payment_charged_back(v_payment_id) THEN
      RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: charged_back' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO refunds (registration_id, payment_id, reason, created_at)
    VALUES (p_registration_id, v_payment_id, 'tournament_rescheduled', v_now)
    ON CONFLICT (registration_id) DO NOTHING
    RETURNING id INTO v_refund_id;

    IF v_refund_id IS NULL THEN
      SELECT id INTO v_refund_id FROM refunds WHERE registration_id = p_registration_id;
    END IF;

    UPDATE registrations
    SET status       = 'withdrawn',
        cancelled_at = v_now
    WHERE id = p_registration_id;
  END IF;

  UPDATE tournament_reschedule_responses
  SET choice       = p_choice,
      responded_by = p_actor_id,
      responded_at = v_now,
      refund_id    = v_refund_id
  WHERE request_id = v_response.request_id
    AND registration_id = p_registration_id;

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'tournament_id', v_registration.tournament_id,
    'request_id', v_response.request_id,
    'choice', p_choice,
    'refund_id', v_refund_id,
    'responded_at', v_now
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION choose_reschedule_option(uuid, uuid, reschedule_choice) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION choose_reschedule_option(uuid, uuid, reschedule_choice) TO service_role;
