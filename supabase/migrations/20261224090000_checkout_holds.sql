-- Checkout holds, re-checks under the lock, and late payments (#1003, from the
-- third #861 review)
--
-- The hold is read from the attempt's due_at. A seat is held while the
-- registration's current payment belongs to a pending checkout attempt whose
-- due_at hasn't passed. count_taken_seats, guard_tournament_prizes_in_checkout
-- and expire_stale_pending_payments read it from there, and
-- checkout_hold_interval() is the one definition of its length (start_checkout
-- sets due_at from it). start_checkout no longer rewrites registered_at on a
-- retry, so registered_at is when the player first registered.
-- expire_stale_pending_payments loses p_ttl: an attempt's due_at says when it
-- lapses.
--
-- Under the tournament lock, start_checkout refuses (TOURNAMENT_NOT_OPEN)
-- unless the tournament is published, has a deadline and a capacity, and
-- registration hasn't closed: now() < COALESCE(registration_closed_at,
-- registration_deadline), the rule registrationStatus applies in src.
-- (registration_closed_at is set at publish, so it is not NULL on an open
-- tournament.) assert_tournament_capacity refuses a NULL capacity too.
--
-- Schedules: replace_tournament_schedule refuses items while either date is
-- NULL (SCHEDULE_INVALID: outside_dates). shift_tournament_schedule deletes the
-- items when either new date is NULL and does nothing when the old start date
-- was NULL; its trigger now also fires when end_date changes.
--
-- Late payments. settle_checkout_attempt now takes a share lock on the
-- tournament first (tournament -> attempt -> lines -> registrations, the order
-- start_checkout uses), so it serialises with a cancellation or reschedule
-- approval, which update the tournament row:
--   * a registration it newly confirms on a cancelled tournament gets a
--     'tournament_cancelled' refund in the same transaction, and the refund
--     sweep sends it (refund_queued);
--   * one it newly confirms while an approved reschedule's choice window is
--     open, from an attempt created before the approval, gets a keep-or-refund
--     choice (reschedule_choice_opened, with the request id) for the webhook to
--     email;
--   * a paid line whose registration was already confirmed on another payment
--     is reported (duplicate_payment, duplicate_registration_ids) for the
--     webhook to alert the platform admins. Refunding it is #1006.
--
-- The #506 single-registration wrappers create_registration_with_payment,
-- start_new_payment_attempt and settle_registration_payment move to
-- supabase/tests/_helpers.sql (schema test); nothing in the app calls them.
--
-- Comments in 006 that this corrects (they move at the next flatten):
-- list_unfired_cancellation_refunds, claim_refund_fire and settle_refund
-- mention refund statuses #989 removed ('pending', 'approved', 'rejected') and
-- idx_payments_chip_transaction; expire_stale_pending_payments says a cart
-- shares registered_at; prize_pool_blocks_registration names the wrappers as
-- its callers, where it is start_checkout.

-- =============================================
-- THE HOLD
-- =============================================
CREATE FUNCTION checkout_hold_interval()
RETURNS interval
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT interval '10 minutes';
$$;

-- A seat is taken by a confirmed registration, or held by one whose current
-- payment is on a pending checkout attempt that hasn't reached its due_at.
CREATE OR REPLACE FUNCTION count_taken_seats(
  p_tournament_id           uuid,
  p_exclude_registration_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COUNT(*)::integer
  FROM registrations r
  LEFT JOIN payments p          ON p.id = r.current_payment_id
  LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND (
      r.status = 'confirmed'
      OR (
        r.status = 'pending_payment'
        AND a.status = 'pending'
        AND a.due_at > now()
      )
    )
    AND (p_exclude_registration_id IS NULL OR r.id <> p_exclude_registration_id);
$$;

CREATE OR REPLACE FUNCTION guard_tournament_prizes_in_checkout()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_live integer;
BEGIN
  IF NEW.prizes IS NOT DISTINCT FROM OLD.prizes
     OR COALESCE(NEW.prizes->>'distribution', 'organizer') <> 'platform' THEN
    RETURN NEW;
  END IF;

  IF declared_prize_total_cents(NEW.prizes) <= COALESCE((
       SELECT SUM(s.total_prize_funding_cents)
       FROM tournament_payout_summary s
       WHERE s.tournament_id = NEW.id
     ), 0) THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*)::integer INTO v_live
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = NEW.id
    AND r.status = 'pending_payment'
    AND a.status = 'pending'
    AND a.due_at > now();

  IF v_live > 0 THEN
    RAISE EXCEPTION
      'PRIZES_IN_CHECKOUT: % checkouts are live; tournament % cannot raise its prizes beyond the funded pool',
      v_live, NEW.id
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION assert_tournament_capacity(
  p_tournament_id           uuid,
  p_exclude_registration_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max     integer;
  v_current integer;
BEGIN
  SELECT max_participants INTO v_max
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;

  IF v_max IS NULL THEN
    RAISE EXCEPTION 'TOURNAMENT_NOT_OPEN: the tournament has no capacity set'
      USING ERRCODE = 'P0001';
  END IF;

  v_current := count_taken_seats(p_tournament_id, p_exclude_registration_id);

  IF v_current >= v_max THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_current, v_max
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

-- A registration's hold lapses at its attempt's due_at; a cart's lines share
-- one attempt, so they lapse together.
DROP FUNCTION expire_stale_pending_payments(interval, uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION expire_stale_pending_payments(
  p_tournament_id   uuid DEFAULT NULL,
  p_registration_id uuid DEFAULT NULL,
  p_player_id       uuid DEFAULT NULL
)
RETURNS TABLE (registration_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH seed AS (
    SELECT r.id, p.checkout_attempt_id
    FROM registrations r
    LEFT JOIN payments p          ON p.id = r.current_payment_id
    LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
    WHERE r.status = 'pending_payment'
      AND (a.due_at IS NULL OR a.due_at <= now())
      AND (p_tournament_id   IS NULL OR r.tournament_id = p_tournament_id)
      AND (p_registration_id IS NULL OR r.id            = p_registration_id)
      AND (p_player_id       IS NULL OR r.player_id     = p_player_id)
  ),
  stale AS (
    SELECT r.id
    FROM registrations r
    LEFT JOIN payments p          ON p.id = r.current_payment_id
    LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
    WHERE r.status = 'pending_payment'
      AND (a.due_at IS NULL OR a.due_at <= now())
      AND (
        r.id IN (SELECT s.id FROM seed s)
        OR r.current_payment_id IN (
          SELECT p.id
          FROM payments p
          WHERE p.checkout_attempt_id IN (
            SELECT s.checkout_attempt_id FROM seed s WHERE s.checkout_attempt_id IS NOT NULL
          )
        )
      )
    FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE registrations r
    SET status              = 'cancelled_payment',
        cancelled_at        = now(),
        cancellation_reason = 'payment_expired'
    FROM stale
    WHERE r.id = stale.id
    RETURNING r.id;
END;
$$;
REVOKE EXECUTE ON FUNCTION expire_stale_pending_payments(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION expire_stale_pending_payments(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION start_checkout(p_payer_user_id uuid, p_tournament_id uuid, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c_max_items                constant integer := 10;
  v_item                     jsonb;
  v_player_id                uuid;
  v_fee_tier                 varchar(50);
  v_amount_cents             integer;
  v_player_ids               uuid[] := ARRAY[]::uuid[];
  v_max                      integer;
  v_commission_rate          numeric(5,2);
  v_organization_id          uuid;
  v_amounts                  record;
  v_reg                      registrations;
  v_superseded               uuid[];
  v_superseded_purchases     jsonb;
  v_attempt_id               uuid;
  v_registration_id          uuid;
  v_payment_id               uuid;
  v_total                    integer := 0;
  v_lines                    jsonb := '[]'::jsonb;
  v_taken                    integer;
  v_status                   tournament_status;
  v_deadline                 timestamptz;
  v_closed_at                timestamptz;
  v_due_at                   timestamptz := now() + checkout_hold_interval();
BEGIN
  IF p_payer_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_CART: a payer is required' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > c_max_items THEN
    RAISE EXCEPTION 'INVALID_CART: between 1 and % participants are required', c_max_items
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_player_id    := (v_item ->> 'player_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;
    IF v_player_id IS NULL OR coalesce(v_fee_tier, '') = ''
       OR v_amount_cents IS NULL OR v_amount_cents < 0 THEN
      RAISE EXCEPTION 'INVALID_CART: every participant needs a player_id, a fee_tier and an amount_cents of 0 or more'
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT (v_fee_tier = ANY (enum_range(NULL::registration_fee_tier)::text[])) THEN
      RAISE EXCEPTION 'INVALID_CART: % is not a fee tier', v_fee_tier
        USING ERRCODE = 'P0001';
    END IF;
    IF v_player_id = ANY (v_player_ids) THEN
      RAISE EXCEPTION 'INVALID_CART: participant % is in the cart twice', v_player_id
        USING ERRCODE = 'P0001';
    END IF;
    v_player_ids := v_player_ids || v_player_id;
  END LOOP;

  SELECT max_participants, commission_rate, organization_id,
         status, registration_deadline, registration_closed_at
  INTO v_max, v_commission_rate, v_organization_id,
       v_status, v_deadline, v_closed_at
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  -- What the route checked before calling, checked again under the lock: a
  -- cancellation approved or registration closed in between commits first.
  IF v_status <> 'published' OR v_deadline IS NULL OR v_max IS NULL
     OR now() >= COALESCE(v_closed_at, v_deadline) THEN
    RAISE EXCEPTION 'TOURNAMENT_NOT_OPEN: registration for tournament % is not open', p_tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  IF prize_pool_blocks_registration(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_POOL_NOT_FUNDED: registration opens once the prize pool is funded'
      USING ERRCODE = 'P0001';
  END IF;

  FOREACH v_player_id IN ARRAY v_player_ids LOOP
    PERFORM assert_participant_not_self_managed_minor(v_player_id);
    PERFORM assert_payer_acts_for(p_payer_user_id, v_player_id);
  END LOOP;

  SELECT array_agg(DISTINCT p.checkout_attempt_id) INTO v_superseded
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND r.player_id = ANY (v_player_ids)
    AND a.status = 'pending';

  IF v_superseded IS NOT NULL THEN
    PERFORM 1 FROM checkout_attempts
    WHERE id = ANY (v_superseded)
    ORDER BY id
    FOR UPDATE;
  END IF;

  FOR v_reg IN
    SELECT * FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = ANY (v_player_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_reg.status = 'confirmed' THEN
      RAISE EXCEPTION 'ALREADY_REGISTERED: participant % is already registered for this tournament', v_reg.player_id
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_superseded IS NOT NULL THEN
    WITH failed AS (
      UPDATE checkout_attempts
      SET status = 'failed'
      WHERE id = ANY (v_superseded)
        AND status = 'pending'
      RETURNING chip_purchase_id
    )
    SELECT coalesce(jsonb_agg(chip_purchase_id) FILTER (WHERE chip_purchase_id IS NOT NULL), '[]'::jsonb)
    INTO v_superseded_purchases
    FROM failed;

    UPDATE payments
    SET status = 'failed'
    WHERE checkout_attempt_id = ANY (v_superseded)
      AND status = 'pending';

    UPDATE registrations r
    SET status              = 'cancelled_payment',
        cancelled_at        = now(),
        cancellation_reason = 'checkout_superseded'
    FROM payments p
    WHERE p.id = r.current_payment_id
      AND p.checkout_attempt_id = ANY (v_superseded)
      AND r.status = 'pending_payment'
      AND (r.player_id IS NULL OR NOT (r.player_id = ANY (v_player_ids)));
  END IF;

  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament_id, p_payer_user_id, 0, v_due_at)
  RETURNING id INTO v_attempt_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_player_id    := (v_item ->> 'player_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;

    SELECT * INTO v_amounts
    FROM compute_registration_amounts(v_amount_cents, v_commission_rate);

    SELECT id INTO v_registration_id
    FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = v_player_id;

    IF v_registration_id IS NULL THEN
      INSERT INTO registrations (player_id, tournament_id, fee_tier, status)
      VALUES (v_player_id, p_tournament_id, v_fee_tier::registration_fee_tier, 'pending_payment')
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET fee_tier            = v_fee_tier::registration_fee_tier,
          status              = 'pending_payment',
          cancelled_at        = NULL,
          cancellation_reason = NULL
      WHERE id = v_registration_id;
    END IF;

    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, fee_tier, currency, status,
      checkout_attempt_id
    ) VALUES (
      'registration', p_tournament_id, v_registration_id, p_payer_user_id, v_organization_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents,
      v_amounts.net_amount_cents, v_fee_tier::registration_fee_tier, 'MYR', 'pending',
      v_attempt_id
    )
    RETURNING id INTO v_payment_id;

    UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;

    v_total := v_total + v_amounts.gross_amount_cents;
    v_lines := v_lines || jsonb_build_object(
      'player_id', v_player_id,
      'registration_id', v_registration_id,
      'payment_id', v_payment_id,
      'fee_tier', v_fee_tier,
      'gross_amount_cents', v_amounts.gross_amount_cents
    );
  END LOOP;

  v_taken := count_taken_seats(p_tournament_id);
  IF v_taken > v_max THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_taken, v_max
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE checkout_attempts SET total_gross_cents = v_total WHERE id = v_attempt_id;

  RETURN jsonb_build_object(
    'checkout_attempt_id', v_attempt_id,
    'total_gross_cents', v_total,
    'due_at', v_due_at,
    'superseded_purchase_ids', coalesce(v_superseded_purchases, '[]'::jsonb),
    'items', v_lines
  );
END;
$function$;

CREATE OR REPLACE FUNCTION replace_tournament_schedule(
  p_tournament_id uuid,
  p_items jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t tournaments%ROWTYPE;
  v_first timestamptz;
  v_last timestamptz;
  v_item jsonb;
  v_title text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_count integer;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF v_t.status = 'cancelled' THEN
    RAISE EXCEPTION 'SCHEDULE_LOCKED: cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF (now() AT TIME ZONE v_t.timezone)::date >= v_t.start_date THEN
    RAISE EXCEPTION 'SCHEDULE_LOCKED: started' USING ERRCODE = 'P0001';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: times' USING ERRCODE = 'P0001';
  END IF;
  v_count := jsonb_array_length(p_items);
  IF v_count > 50 THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: too_many' USING ERRCODE = 'P0001';
  END IF;
  IF v_count > 0 AND (v_t.start_date IS NULL OR v_t.end_date IS NULL) THEN
    RAISE EXCEPTION 'SCHEDULE_INVALID: outside_dates' USING ERRCODE = 'P0001';
  END IF;

  v_first := v_t.start_date::timestamp AT TIME ZONE v_t.timezone;
  v_last := (v_t.end_date + 1)::timestamp AT TIME ZONE v_t.timezone;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_title := btrim(coalesce(v_item->>'title', ''));
    IF v_title = '' OR length(v_title) > 120 THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: title' USING ERRCODE = 'P0001';
    END IF;
    BEGIN
      v_starts := (v_item->>'starts_at')::timestamptz;
      v_ends := (v_item->>'ends_at')::timestamptz;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: times' USING ERRCODE = 'P0001';
    END;
    IF v_starts IS NULL OR v_ends IS NULL THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: times' USING ERRCODE = 'P0001';
    END IF;
    IF v_ends < v_starts THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: order' USING ERRCODE = 'P0001';
    END IF;
    IF v_starts < v_first OR v_ends > v_last THEN
      RAISE EXCEPTION 'SCHEDULE_INVALID: outside_dates' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  DELETE FROM tournament_schedule_items WHERE tournament_id = p_tournament_id;

  INSERT INTO tournament_schedule_items (tournament_id, title, starts_at, ends_at, sort_order)
  SELECT p_tournament_id, i.title, i.starts_at, i.ends_at,
         (row_number() OVER (ORDER BY i.starts_at, i.ends_at, i.title) - 1)::smallint
  FROM (
    SELECT btrim(e->>'title') AS title,
           (e->>'starts_at')::timestamptz AS starts_at,
           (e->>'ends_at')::timestamptz AS ends_at
    FROM jsonb_array_elements(p_items) AS e
  ) i;

  RETURN v_count;
END;
$$;

-- A draft's dates may be cleared or set for the first time (#988). Items need
-- both dates, so clearing either deletes them; with no old start date there is
-- nothing to shift.
CREATE OR REPLACE FUNCTION shift_tournament_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer;
BEGIN
  IF NEW.start_date IS NULL OR NEW.end_date IS NULL THEN
    DELETE FROM tournament_schedule_items WHERE tournament_id = NEW.id;
    RETURN NULL;
  END IF;
  IF OLD.start_date IS NULL OR NEW.start_date = OLD.start_date THEN
    RETURN NULL;
  END IF;

  v_days := NEW.start_date - OLD.start_date;
  UPDATE tournament_schedule_items
  SET starts_at = ((starts_at AT TIME ZONE NEW.timezone) + v_days * interval '1 day') AT TIME ZONE NEW.timezone,
      ends_at   = ((ends_at   AT TIME ZONE NEW.timezone) + v_days * interval '1 day') AT TIME ZONE NEW.timezone
  WHERE tournament_id = NEW.id;
  RETURN NULL;
END;
$$;

DROP TRIGGER shift_tournament_schedule ON tournaments;
CREATE TRIGGER shift_tournament_schedule
AFTER UPDATE OF start_date, end_date ON tournaments
FOR EACH ROW
WHEN (OLD.start_date IS DISTINCT FROM NEW.start_date
      OR OLD.end_date IS DISTINCT FROM NEW.end_date)
EXECUTE FUNCTION shift_tournament_schedule();

CREATE OR REPLACE FUNCTION settle_checkout_attempt(
  p_checkout_attempt_id uuid,
  p_paid                boolean,
  p_amount_cents        integer DEFAULT NULL,
  p_payment_method      varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt         checkout_attempts;
  v_line            payments;
  v_amount_mismatch boolean := false;
  v_newly           uuid[] := ARRAY[]::uuid[];
  v_registrations   uuid[];
  v_duplicates      uuid[] := ARRAY[]::uuid[];
  v_refunded        uuid[] := ARRAY[]::uuid[];
  v_choices         uuid[] := ARRAY[]::uuid[];
  v_tournament      tournaments;
  v_reschedule      tournament_reschedule_requests;
BEGIN
  -- The tournament first, in share mode: the order start_checkout locks in,
  -- and it waits for a cancellation or reschedule approval that is updating
  -- the tournament, so this sees its outcome and it sees this one's.
  SELECT t.* INTO v_tournament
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

  SELECT coalesce(array_agg(registration_id ORDER BY id), ARRAY[]::uuid[])
  INTO v_registrations
  FROM payments
  WHERE checkout_attempt_id = p_checkout_attempt_id;

  IF p_paid THEN
    IF v_attempt.status <> 'paid' THEN
      IF p_amount_cents IS NOT NULL
         AND p_amount_cents <> v_attempt.total_gross_cents THEN
        v_amount_mismatch := true;
      ELSE
        UPDATE checkout_attempts
        SET status         = 'paid',
            paid_at        = now(),
            payment_method = coalesce(p_payment_method, payment_method)
        WHERE id = p_checkout_attempt_id;

        FOR v_line IN
          SELECT * FROM payments
          WHERE checkout_attempt_id = p_checkout_attempt_id
            AND status <> 'paid'
          ORDER BY id
          FOR UPDATE
        LOOP
          UPDATE payments
          SET status         = 'paid',
              paid_at        = now(),
              payment_method = coalesce(p_payment_method, payment_method)
          WHERE id = v_line.id;

          UPDATE registrations
          SET status              = 'confirmed',
              confirmed_at        = now(),
              current_payment_id  = v_line.id,
              cancelled_at        = NULL,
              cancellation_reason = NULL
          WHERE id = v_line.registration_id
            AND status <> 'confirmed';
          IF FOUND THEN
            v_newly := v_newly || v_line.registration_id;
          ELSE
            -- Already confirmed on another payment: this money came in twice.
            v_duplicates := v_duplicates || v_line.registration_id;
          END IF;
        END LOOP;

        -- Real money wins, so the registrations are confirmed; on a tournament
        -- cancelled since the checkout started, they are refunded at once.
        IF v_tournament.status = 'cancelled' AND cardinality(v_newly) > 0 THEN
          WITH queued AS (
            INSERT INTO refunds (registration_id, refund_amount_cents, reason, requested_at)
            SELECT p.registration_id, p.gross_amount_cents, 'tournament_cancelled', now()
            FROM payments p
            WHERE p.checkout_attempt_id = p_checkout_attempt_id
              AND p.registration_id = ANY (v_newly)
              AND p.gross_amount_cents > 0
            ON CONFLICT (registration_id) DO NOTHING
            RETURNING registration_id
          )
          SELECT coalesce(array_agg(registration_id), ARRAY[]::uuid[]) INTO v_refunded FROM queued;
        END IF;

        -- A checkout started before a reschedule was approved and paid during
        -- its choice window gets the same keep-or-refund choice.
        IF v_tournament.status <> 'cancelled' AND cardinality(v_newly) > 0 THEN
          SELECT * INTO v_reschedule
          FROM tournament_reschedule_requests
          WHERE tournament_id = v_tournament.id
            AND status = 'approved'
            AND choice_deadline > now()
            AND reviewed_at > v_attempt.created_at
          ORDER BY reviewed_at DESC
          LIMIT 1;
          IF FOUND THEN
            WITH opened AS (
              INSERT INTO tournament_reschedule_choices (request_id, registration_id)
              SELECT v_reschedule.id, r FROM unnest(v_newly) AS r
              ON CONFLICT DO NOTHING
              RETURNING registration_id
            )
            SELECT coalesce(array_agg(registration_id), ARRAY[]::uuid[]) INTO v_choices FROM opened;
          END IF;
        END IF;
      END IF;
    END IF;
  ELSIF v_attempt.status = 'pending' THEN
    UPDATE checkout_attempts SET status = 'failed' WHERE id = p_checkout_attempt_id;

    FOR v_line IN
      SELECT * FROM payments
      WHERE checkout_attempt_id = p_checkout_attempt_id
        AND status = 'pending'
      ORDER BY id
      FOR UPDATE
    LOOP
      UPDATE payments SET status = 'failed' WHERE id = v_line.id;

      UPDATE registrations
      SET status = 'failed_payment'
      WHERE id = v_line.registration_id
        AND current_payment_id = v_line.id
        AND status = 'pending_payment';
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'checkout_attempt_id', p_checkout_attempt_id,
    'registration_ids', to_jsonb(v_registrations),
    'already_processed', v_attempt.status = 'paid',
    'amount_mismatch', v_amount_mismatch,
    'newly_confirmed', to_jsonb(v_newly),
    'refund_queued', to_jsonb(v_refunded),
    'reschedule_request_id', CASE WHEN cardinality(v_choices) > 0 THEN v_reschedule.id END,
    'reschedule_choice_opened', to_jsonb(v_choices),
    'duplicate_payment', cardinality(v_duplicates) > 0,
    'duplicate_registration_ids', to_jsonb(v_duplicates)
  );
END;
$$;

-- =============================================
-- TEST-ONLY WRAPPERS LEAVE THE SCHEMA
-- =============================================
DROP FUNCTION create_registration_with_payment(uuid, uuid, varchar, integer, uuid);
DROP FUNCTION start_new_payment_attempt(uuid, varchar, integer, uuid);
DROP FUNCTION settle_registration_payment(uuid, boolean, integer, varchar);
