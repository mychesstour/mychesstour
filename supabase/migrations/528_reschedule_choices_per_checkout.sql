-- =============================================================================
-- 528 — One reschedule choice per checkout, made by the payer (#1259)
--
-- After a tournament moved, each player was asked on their own whether to keep
-- the place or take a refund, and could switch from keep to refund until the
-- deadline. One payment could so be refunded several times, days apart, to a
-- payer who might not even be allowed to choose.
--
-- Now the payer answers for every player of the checkout at once, and the
-- answer is final. choose_reschedule_options replaces choose_reschedule_option,
-- and list_my_reschedule_choices gives the payer the form: a payer may no
-- longer look after a player they paid for, and can't read that registration.
--
-- An entry with nothing to refund (free, or charged back) has no choice. It
-- keeps its place, and its response stays unanswered.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

DROP FUNCTION choose_reschedule_option(uuid, uuid, reschedule_choice);

-- p_choices is [{"registration_id": …, "choice": "keep" | "refund"}, …], with
-- each player of the checkout who has something to refund exactly once.
--
-- Locks the tournament, then the checkout, like settle_checkout_attempt. The
-- checkout's lock makes a second submission wait and then find the answers.
CREATE FUNCTION choose_reschedule_options(
  p_checkout_attempt_id uuid,
  p_payer_user_id       uuid,
  p_choices             jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_status     tournament_status;
  v_request    tournament_reschedule_requests;
  v_choosable  uuid[];
  v_given      uuid[];
  v_refunds    uuid[];
  v_entry      record;
  v_refund_id  integer;
  v_total      integer := 0;
  v_now        timestamptz := now();
BEGIN
  IF jsonb_typeof(p_choices) IS DISTINCT FROM 'array'
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_choices) e
       WHERE e->>'registration_id' IS NULL
          OR e->>'choice' IS NULL
          OR e->>'choice' NOT IN ('keep', 'refund')
     ) THEN
    RAISE EXCEPTION 'a choice is required for every player' USING ERRCODE = '22023';
  END IF;

  SELECT t.status INTO v_status
  FROM tournaments t
  WHERE t.id = (SELECT tournament_id FROM checkout_attempts WHERE id = p_checkout_attempt_id)
  FOR SHARE;

  SELECT * INTO v_attempt
  FROM checkout_attempts
  WHERE id = p_checkout_attempt_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout attempt % not found', p_checkout_attempt_id USING ERRCODE = 'P0002';
  END IF;
  IF v_attempt.payer_user_id IS DISTINCT FROM p_payer_user_id THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_request
  FROM tournament_reschedule_requests q
  WHERE q.tournament_id = v_attempt.tournament_id
    AND q.status = 'approved'
    AND EXISTS (
      SELECT 1
      FROM tournament_reschedule_responses c
      JOIN registrations r ON r.id = c.registration_id
      JOIN payments p ON p.id = r.current_payment_id
      WHERE c.request_id = q.id
        AND p.checkout_attempt_id = p_checkout_attempt_id
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reschedule response for checkout attempt %', p_checkout_attempt_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM registrations r
  JOIN payments p ON p.id = r.current_payment_id
  WHERE p.checkout_attempt_id = p_checkout_attempt_id
  ORDER BY r.id
  FOR UPDATE OF r;

  IF EXISTS (
    SELECT 1
    FROM tournament_reschedule_responses c
    JOIN registrations r ON r.id = c.registration_id
    JOIN payments p ON p.id = r.current_payment_id
    WHERE c.request_id = v_request.id
      AND p.checkout_attempt_id = p_checkout_attempt_id
      AND c.choice IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: already_answered' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.choice_deadline <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: deadline_passed' USING ERRCODE = 'P0001';
  END IF;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(array_agg(r.id ORDER BY r.id), '{}') INTO v_choosable
  FROM tournament_reschedule_responses c
  JOIN registrations r ON r.id = c.registration_id
  JOIN payments p ON p.id = r.current_payment_id
  WHERE c.request_id = v_request.id
    AND p.checkout_attempt_id = p_checkout_attempt_id
    AND r.status = 'confirmed'
    AND p.gross_amount_cents > 0
    AND NOT is_payment_charged_back(p.id);
  IF cardinality(v_choosable) = 0 THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: nothing_to_refund' USING ERRCODE = 'P0001';
  END IF;

  SELECT array_agg(e.registration_id ORDER BY e.registration_id),
         COALESCE(array_agg(e.registration_id) FILTER (WHERE e.choice = 'refund'), '{}')
  INTO v_given, v_refunds
  FROM jsonb_to_recordset(p_choices) AS e(registration_id uuid, choice reschedule_choice);
  IF v_given IS DISTINCT FROM v_choosable THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_PLAYERS_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  FOR v_entry IN
    SELECT r.id AS registration_id, p.id AS payment_id, p.gross_amount_cents
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = ANY (v_choosable)
    ORDER BY p.id
  LOOP
    v_refund_id := NULL;

    IF v_entry.registration_id = ANY (v_refunds) THEN
      INSERT INTO refunds (registration_id, payment_id, reason, created_at)
      VALUES (v_entry.registration_id, v_entry.payment_id, 'tournament_rescheduled', v_now)
      ON CONFLICT (payment_id) DO NOTHING
      RETURNING id INTO v_refund_id;

      IF v_refund_id IS NULL THEN
        SELECT id INTO v_refund_id FROM refunds WHERE payment_id = v_entry.payment_id;
      END IF;

      UPDATE registrations
      SET status       = 'withdrawn',
          cancelled_at = v_now
      WHERE id = v_entry.registration_id;

      v_total := v_total + v_entry.gross_amount_cents;
    END IF;

    UPDATE tournament_reschedule_responses
    SET choice       = CASE WHEN v_entry.registration_id = ANY (v_refunds) THEN 'refund' ELSE 'keep' END::reschedule_choice,
        responded_by = p_payer_user_id,
        responded_at = v_now,
        refund_id    = v_refund_id
    WHERE request_id = v_request.id
      AND registration_id = v_entry.registration_id;
  END LOOP;

  RETURN jsonb_build_object(
    'checkout_attempt_id', p_checkout_attempt_id,
    'tournament_id',       v_attempt.tournament_id,
    'request_id',          v_request.id,
    'refunded',            cardinality(v_refunds),
    'refund_total_cents',  v_total,
    'responded_at',        v_now
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION choose_reschedule_options(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION choose_reschedule_options(uuid, uuid, jsonb) TO service_role;

-- The caller's own checkouts that still wait for an answer, one row per
-- player. A checkout with nothing to choose isn't listed. It takes no user id:
-- it only ever answers for auth.uid().
CREATE FUNCTION list_my_reschedule_choices()
RETURNS TABLE (
  checkout_attempt_id uuid,
  tournament_name     varchar,
  timezone            varchar,
  old_start_date      date,
  old_end_date        date,
  new_start_date      date,
  new_end_date        date,
  choice_deadline     timestamptz,
  registration_id     uuid,
  first_name          varchar,
  last_name           varchar,
  gross_amount_cents  integer,
  is_charged_back     boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH entries AS (
    SELECT a.id AS checkout_attempt_id,
           t.name, t.timezone,
           q.old_start_date, q.old_end_date, q.new_start_date, q.new_end_date, q.choice_deadline,
           r.id AS registration_id,
           pl.first_name, pl.last_name,
           p.id AS payment_id, p.gross_amount_cents,
           is_payment_charged_back(p.id) AS is_charged_back,
           c.choice
    FROM checkout_attempts a
    JOIN tournaments t ON t.id = a.tournament_id AND t.status <> 'cancelled'
    JOIN tournament_reschedule_requests q
      ON q.tournament_id = t.id AND q.status = 'approved' AND q.choice_deadline > now()
    JOIN payments p ON p.checkout_attempt_id = a.id
    JOIN registrations r ON r.current_payment_id = p.id AND r.status IN ('confirmed', 'withdrawn')
    JOIN tournament_reschedule_responses c ON c.request_id = q.id AND c.registration_id = r.id
    LEFT JOIN players pl ON pl.id = r.player_id
    WHERE a.payer_user_id = (SELECT auth.uid())
      AND a.status = 'paid'
  )
  SELECT e.checkout_attempt_id, e.name, e.timezone,
         e.old_start_date, e.old_end_date, e.new_start_date, e.new_end_date, e.choice_deadline,
         e.registration_id, e.first_name, e.last_name, e.gross_amount_cents, e.is_charged_back
  FROM entries e
  WHERE NOT EXISTS (
          SELECT 1 FROM entries a
          WHERE a.checkout_attempt_id = e.checkout_attempt_id AND a.choice IS NOT NULL
        )
    AND EXISTS (
          SELECT 1 FROM entries o
          WHERE o.checkout_attempt_id = e.checkout_attempt_id
            AND o.gross_amount_cents > 0
            AND NOT o.is_charged_back
        )
  ORDER BY e.choice_deadline, e.checkout_attempt_id, e.payment_id;
$$;

REVOKE EXECUTE ON FUNCTION list_my_reschedule_choices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION list_my_reschedule_choices() TO authenticated, service_role;
