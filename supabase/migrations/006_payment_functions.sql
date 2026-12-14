-- =============================================
-- REGISTRATION + PAYMENT MONEY FUNCTIONS
-- A checkout attempt (checkout_attempts, 001) is one CHIP purchase for one or
-- more registrations in a tournament (#506). payments is an append-only ledger:
-- each registration gets one immutable line item per attempt, never
-- mutated/re-priced. registrations.current_payment_id (001) points at the
-- active line item. Settlement only terminalizes the registration for its
-- *current* attempt, so a stale/superseded purchase's webhook can't flip the live
-- attempt. A single payment-timeout window (10 min) governs the CHIP `due`, the
-- seat hold (assert_tournament_capacity), resume "is-live", and expiry; a late
-- `paid` webhook can still rescue a just-expired registration.
-- =============================================

-- =============================================
-- SHARED COMMISSION MATH (#851)
-- Single source of truth for each registration line item's amounts, used by
-- start_checkout. The player pays the entry fee and nothing more; MCT's
-- commission comes out of the organizer's share, rounded down to the sen
-- (RM25.01 at 8% is 200 sen, RM22.00 is 176).
--
--   platform_fee = floor(amount * commission_rate / 100)
--   gross        = amount                  (what the player pays)
--   net          = amount - platform_fee   (what the organizer nets)
-- =============================================
CREATE FUNCTION compute_registration_amounts(
  p_amount_cents    integer,
  p_commission_rate numeric,
  OUT platform_fee_cents integer,
  OUT gross_amount_cents integer,
  OUT net_amount_cents   integer
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  platform_fee_cents := FLOOR(p_amount_cents::numeric * p_commission_rate / 100)::integer;
  gross_amount_cents := p_amount_cents;
  net_amount_cents   := p_amount_cents - platform_fee_cents;
END;
$$;

-- =============================================
-- CHECKOUT GUARDS (#705)
-- self_managed_minor (#711): true when the player has an account of their own
-- and their date of birth makes them under 18 today in Malaysia
-- (eighteenth_birthday, malaysia_today), so someone born on 29 February is 18
-- on 1 March, matching isUnderAdultAge in src/lib/auth/adult-age.ts. No date
-- of birth means no refusal. Dependents (no account) are exempt: a guardian
-- registers them.
--
-- Signup refuses under-18s (#710), PATCH /api/v1/profile won't save an
-- under-18 date of birth on a player with an account, and checkout refuses an
-- under-18 participant with an account of their own (checkParticipantAge in
-- registrations/validators.ts). This is the database backstop, for a date of
-- birth written some other way: support or a script.
-- =============================================
CREATE OR REPLACE FUNCTION self_managed_minor(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM player_profiles p
    WHERE p.id = p_player_id
      AND p.user_id IS NOT NULL
      AND eighteenth_birthday(p.date_of_birth) > malaysia_today()
  );
$$;

-- =============================================
-- ASSERT PARTICIPANT NOT SELF MANAGED MINOR
-- =============================================
-- Raises UNDER_18 (P0001), which the checkout route maps to the same 422 as its
-- own check. Both checkout functions call it for the participant
-- (registrations.user_id), whoever pays. Confirmed registrations and
-- settlement aren't touched.
CREATE OR REPLACE FUNCTION assert_participant_not_self_managed_minor(p_player_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF self_managed_minor(p_player_id) THEN
    RAISE EXCEPTION 'UNDER_18: a self-managed account holder under 18 can''t register; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

-- =============================================
-- ASSERT PAYER ACTS FOR
-- =============================================
-- Passes when payer and participant are the same person (#714). Otherwise it
-- needs an active guardianship from the payer to the participant (NOT_GUARDIAN,
-- 42501) whose minor-basis authority hasn't aged out (AGED_OUT, 42501, #721),
-- and takes a FOR SHARE lock on that row until the transaction ends.
-- revoke_dependent locks the same row FOR UPDATE before it looks for a pending
-- payment, so the two serialise: a revoke that commits first makes this raise,
-- and a checkout that commits first makes the revoke refuse with
-- DEPENDENT_HAS_PENDING_PAYMENT. The checkout functions run as the service
-- role, where app_user_id() is NULL, so this is the backstop for the route's
-- can_act_for() check.
CREATE OR REPLACE FUNCTION assert_payer_acts_for(
  p_payer_user_id   uuid,
  p_participant_id  uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_basis guardianship_basis;
BEGIN
  IF EXISTS (
    SELECT 1 FROM player_profiles
    WHERE id = p_participant_id AND user_id = p_payer_user_id
  ) THEN
    RETURN;
  END IF;

  SELECT basis INTO v_basis
  FROM guardianships
  WHERE guardian_user_id = p_payer_user_id
    AND dependent_player_id = p_participant_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_GUARDIAN: the payer can''t register this participant'
      USING ERRCODE = '42501';
  END IF;

  IF minor_guardianship_aged_out(
       v_basis,
       (SELECT date_of_birth FROM player_profiles WHERE id = p_participant_id)
     ) THEN
    RAISE EXCEPTION 'AGED_OUT: the participant has turned 18, so their guardian can no longer register them'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

-- =============================================
-- START CHECKOUT
-- p_items: [{"user_id": uuid, "fee_tier": text, "amount_cents": int}, ...],
-- one per participant, at most 10, no participant twice. amount_cents is the
-- tier's entry fee, which is what the player pays; compute_registration_amounts
-- works out MCT's commission and the organizer's net.
--
-- In order, all under the tournament row lock:
--   1. the prize pool must be funded (PRIZE_POOL_NOT_FUNDED)
--   2. every participant: assert_participant_not_self_managed_minor and
--      assert_payer_acts_for
--   3. the pending attempts the participants' registrations are on are
--      locked, then the registrations. A settle locks an attempt before its
--      registrations too, so the two can't deadlock.
--   4. a confirmed or forfeited registration refuses the cart
--      (ALREADY_REGISTERED: <user id>)
--   5. those pending attempts are superseded: marked failed with their pending
--      line items, so their webhooks can't settle the live attempt (a late
--      paid still can: real money wins). A registration on a superseded
--      attempt that isn't in this cart is released (cancelled_payment,
--      'checkout_superseded'), so it doesn't keep holding a seat. Their CHIP
--      purchase ids are returned for the caller to cancel.
--   6. one attempt, then per participant: resume the existing registration
--      (pending_payment, failed_payment or cancelled_payment) or insert one,
--      insert its line item and point current_payment_id at it
--   7. capacity: inserts are checked by the capacity trigger; a final count
--      covers resumed rows. Anything over the limit rolls the whole cart back.
--
-- Returns {checkout_attempt_id, total_gross_cents, superseded_purchase_ids,
-- items: [{user_id, registration_id, payment_id, fee_tier,
-- gross_amount_cents}]} in the order given.
-- =============================================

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

-- =============================================
-- SETTLE CHECKOUT ATTEMPT (idempotent, keyed by the attempt)
--   paid  → if the attempt isn't paid yet and p_amount_cents (CHIP's total)
--           matches total_gross_cents: the attempt and every line item not yet
--           paid become paid, and each registration not yet confirmed is
--           confirmed and pointed at its line item. That includes a
--           registration whose attempt was superseded or expired: real money
--           wins. A mismatch changes nothing and is reported for ops.
--   !paid → only a still-pending attempt fails, with its pending line items.
--           A registration becomes failed_payment only where that line item is
--           its current payment.
-- Locks the attempt, then its line items, then their registrations.
--
-- Returns {checkout_attempt_id, registration_ids, already_processed,
-- amount_mismatch, newly_confirmed: [registration ids]}. newly_confirmed lists
-- only the registrations this call confirmed, so the "You're registered" email
-- goes out once per participant however many paths settle.
-- =============================================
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
-- EXPIRE STALE PENDING PAYMENTS (app-owned, time-based)
-- CHIP emits no expiry webhook (see wiki/chip-webhook.md), so an abandoned
-- checkout never terminalizes on its own. Flips pending_payment registrations
-- older than the TTL to cancelled_payment, scoped to one registration, one
-- tournament, or one user (so read paths only sweep what they display); unscoped
-- it doubles as a future pg_cron backstop. Leaves the payment row pending so a
-- late `paid` webhook can still rescue the registration. FOR UPDATE SKIP LOCKED
-- so concurrent callers don't block. Returns the expired registration ids.
-- A registration's hold lapses at its checkout attempt's due_at (#1003); a
-- cart's lines share one attempt, so they lapse together.
-- =============================================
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

-- =============================================
-- LIST UNFIRED CANCELLATION REFUNDS (#496)
-- The work list for the refund sweep (POST /api/v1/cron/refunds), which sends
-- cancellation refunds to CHIP off the admin's request. Returns refunds, across
-- every cancelled tournament, that are still owed and that nobody has fired yet
-- (last_fired_at NULL). Oldest request first, at most p_limit rows, so each run
-- takes a bounded chunk and the next run carries on.
--
-- Excludes:
--   * refunds queued less than p_min_age ago. The approval emails players that
--     the tournament is off after its response; this gap keeps a sweep that
--     happens to run right then from settling a refund (and emailing "refund
--     completed") ahead of that notice.
--   * refunds whose registration payment has no CHIP purchase. claim_refund_fire
--     refuses those ('no_purchase') without stamping them, so listing them would
--     have every run retry them. They show on the stuck list instead.
--   * refunds on tournaments that aren't cancelled: cancellation refunds are the
--     only ones the sweep may send. A future player-requested refund (#509)
--     that awaits review must not be fired by it.
-- Once fired, a refund leaves this list for good; if it doesn't settle, it is
-- the admin re-fire's (list_stuck_refunds / claim_refund_fire) to deal with.
-- =============================================
CREATE OR REPLACE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  refund_id     uuid,
  tournament_id uuid,
  requested_at  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, t.id, rf.requested_at
  FROM refunds rf
  JOIN registrations r     ON r.id = rf.registration_id
  JOIN tournaments t       ON t.id = r.tournament_id
  JOIN payments p          ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
   AND a.chip_purchase_id IS NOT NULL
  WHERE (t.status = 'cancelled' OR rf.reason = 'tournament_rescheduled')
    AND rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND rf.last_fired_at IS NULL
    AND rf.requested_at <= now() - p_min_age
  ORDER BY rf.requested_at, rf.id
  LIMIT p_limit;
$$;

-- =============================================
-- REFUND FIRE DUE (#497)
-- Whether an unsettled refund may be sent to CHIP again. Unsettled is
-- overloaded: a refund that was fired a moment ago and is waiting on its payment.refunded
-- webhook looks exactly like one that is stuck. So a refund is due only when:
--   * it was never fired (the refund sweep hasn't reached it), or
--   * it was fired at least p_min_age ago and nothing has settled it since.
-- A reported failure does NOT shorten the wait. purchase.refund_failure is
-- correlated by the original purchase only, so a late failure from an earlier
-- fire is indistinguishable from one for the latest fire; letting it make the
-- refund due would let a second claim through while the latest fire is still
-- reconciling or POSTing to CHIP. The age rule alone is what the in-flight
-- guard rests on.
-- Shared by claim_refund_fire and list_stuck_refunds so the button and the list
-- can't disagree. Not SECURITY DEFINER: it reads nothing.
-- =============================================
CREATE OR REPLACE FUNCTION refund_fire_due(
  p_last_fired_at timestamptz,
  p_min_age       interval
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_last_fired_at IS NULL
      OR p_last_fired_at <= now() - p_min_age;
$$;

-- =============================================
-- CLAIM REFUND FIRE (#497)
-- Called immediately before the app asks CHIP to refund (POST /purchases/{id}/
-- refund/), by both the refund sweep and the ops re-fire. Locks the refund,
-- re-checks it, and stamps last_fired_at in one step, so two admins pressing
-- "Retry" together (or a retry racing the refund sweep) can't both reach CHIP.
--
-- Refuses, without stamping, a refund that:
--   * has processed_at or chip_refund_id set → 'settled'.
--     Re-POSTing /refund/ against a purchase whose money already went back
--     returns 400 purchase_refund_error; settle_refund is idempotent but CHIP
--     is not ours to re-call.
--   * isn't due (refund_fire_due) → 'in_flight'.
--   * has no paid registration payment with a CHIP purchase id → 'no_purchase'.
--     Nothing to refund against; left unstamped so it stays on the stuck list
--     for someone to resolve by hand.
--   * doesn't exist → 'not_found'.
--
-- One CHIP purchase may have paid for several registrations (#506), and a
-- refund returns its own registration's money only. So a claim also hands back
-- the amount to refund, the purchase's total, and how much of that purchase
-- has already been refunded through other registrations: the caller sends a
-- partial refund and can tell whether CHIP already holds this one.
--
-- Returns {"claimed": true, "original_chip_purchase_id", "refund_amount_cents",
-- "purchase_total_cents", "already_refunded_cents"} once claimed, or
-- {"claimed": false, "reason": <one of the above>}.
-- =============================================
CREATE OR REPLACE FUNCTION claim_refund_fire(
  p_refund_id uuid,
  p_min_age   interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund   refunds;
  v_attempt  checkout_attempts;
  v_refunded integer;
BEGIN
  SELECT * INTO v_refund FROM refunds WHERE id = p_refund_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_refund.processed_at IS NOT NULL
     OR v_refund.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_refund.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT a.* INTO v_attempt
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.id = v_refund.registration_id;

  IF v_attempt.chip_purchase_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  SELECT coalesce(sum(rf.refund_amount_cents), 0)::integer INTO v_refunded
  FROM payments p
  JOIN refunds rf ON rf.registration_id = p.registration_id
  WHERE p.checkout_attempt_id = v_attempt.id
    AND rf.id <> v_refund.id
    AND rf.processed_at IS NOT NULL;

  UPDATE refunds SET last_fired_at = now() WHERE id = p_refund_id;

  RETURN jsonb_build_object(
    'claimed', true,
    'original_chip_purchase_id', v_attempt.chip_purchase_id,
    'refund_amount_cents', v_refund.refund_amount_cents,
    'purchase_total_cents', v_attempt.total_gross_cents,
    'already_refunded_cents', v_refunded
  );
END;
$$;

-- =============================================
-- LIST STUCK REFUNDS (#497)
-- Every refund, across all tournaments, that is still owed and is due a re-fire
-- (refund_fire_due): never fired, fired p_min_age ago with no answer, or failed
-- since it was fired. What the admin "Stuck refunds" page lists and the admin
-- dashboard counts. Oldest request first.
--
-- A never-fired refund counts only once it was queued p_min_age ago. The refund
-- sweep (#496), not the approval, sends a new cancellation's refunds, so every
-- refund starts out unfired; listing them straight away would raise the
-- dashboard's stuck banner on every approval. One still unfired after
-- p_min_age is one the sweep didn't get to, and that is worth a look. The list
-- stays a subset of what claim_refund_fire accepts, so a Retry on it still works.
--
-- original_chip_purchase_id is NULL when the registration payment has no CHIP
-- purchase: claim_refund_fire refuses those ('no_purchase'), so the page shows
-- them as needing a hand rather than offering a retry.
-- =============================================
CREATE OR REPLACE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  refund_id                 uuid,
  registration_id           uuid,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  amount_cents              integer,
  requested_at              timestamptz,
  last_fired_at             timestamptz,
  failed_at                 timestamptz,
  original_chip_purchase_id varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, rf.registration_id, t.id, t.name,
         NULLIF(trim(concat_ws(' ', up.first_name, up.last_name)), ''),
         u.email,
         rf.refund_amount_cents, rf.requested_at, rf.last_fired_at, rf.failed_at,
         a.chip_purchase_id
  FROM refunds rf
  JOIN registrations r ON r.id = rf.registration_id
  JOIN tournaments t   ON t.id = r.tournament_id
  LEFT JOIN payments p ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  LEFT JOIN payments cp ON cp.id = r.current_payment_id
  LEFT JOIN users u     ON u.id = cp.user_id
  LEFT JOIN player_profiles up ON up.user_id = u.id
  WHERE rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND refund_fire_due(rf.last_fired_at, p_min_age)
    AND (rf.last_fired_at IS NOT NULL OR rf.requested_at <= now() - p_min_age)
  ORDER BY rf.requested_at, rf.id;
$$;

-- =============================================
-- SETTLE REFUND (idempotent, keyed by a specific refund row)
--   paid  → the CHIP refund cleared: append a type='refund' payment ledger row
--           mirroring the original registration payment's positive magnitudes
--           (so tournament_payout_summary reverses that registration's revenue),
--           and stamp the refund processed with the CHIP refund id.
--           Idempotent: a refund already processed (processed_at set) is a no-op.
--           The unique uniq_paid_refund_per_registration index is the last line
--           of defence if the sync response and the webhook settle the same
--           refund concurrently.
--   !paid → the CHIP refund failed: record the CHIP refund id (if any) but leave
--           the refund unprocessed so ops can retry; no ledger row.
--           failed_at is stamped the first time only.
-- The refund id is used as the correlation handle; p_chip_refund_id is the CHIP
-- refund Payment id (distinct from the original purchase id).
--
-- The result says whether THIS call did the work, so the caller can send the
-- refund outcome email exactly once (#512). A refund can be settled twice (the
-- sync response and the webhook for the same refund) and CHIP may redeliver a
-- failure, and every one of those calls returns without error:
--   newly_settled → this call booked the refund. Exactly one call ever does.
--   newly_failed  → this call recorded the refund's FIRST failure. A redelivered
--                   or repeated failure reports false, so the player hears about
--                   a failure once, and about the money landing once.
-- =============================================

CREATE OR REPLACE FUNCTION public.settle_refund(p_refund_id uuid, p_chip_refund_id character varying, p_paid boolean, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_refund   refunds;
  v_src      payments;
  v_settled  boolean := false;
  v_payment  uuid;
BEGIN
  SELECT * INTO v_refund FROM refunds WHERE id = p_refund_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'refund % not found', p_refund_id USING ERRCODE = 'P0002';
  END IF;

  -- Already processed → idempotent no-op (a late/duplicate webhook or a
  -- sync+webhook race). Report back without touching the ledger.
  IF v_refund.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'refund_id', v_refund.id,
      'registration_id', v_refund.registration_id,
      'already_processed', true,
      'settled', true,
      'newly_settled', false,
      'newly_failed', false
    );
  END IF;

  IF p_paid THEN
    -- Source the original paid registration payment to mirror its amounts. If it
    -- can't be found the money model is inconsistent — fail loudly rather than
    -- book a malformed refund row.
    SELECT p.* INTO v_src
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = v_refund.registration_id
      AND p.type = 'registration'
      AND p.status = 'paid';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'no paid registration payment for refund %', p_refund_id USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, status, paid_at
    ) VALUES (
      'refund', v_src.tournament_id, v_src.registration_id, v_src.user_id, v_src.organization_id,
      v_src.gross_amount_cents, v_src.platform_fee_cents, v_src.net_amount_cents, v_src.currency,
      p_payment_method, 'paid', now()
    )
    RETURNING id INTO v_payment;

    UPDATE refunds
      SET chip_refund_id = p_chip_refund_id,
          payment_id     = v_payment,
          processed_at   = now()
      WHERE id = p_refund_id;

    v_settled := true;
  ELSE
    -- Failure: record the CHIP refund id for traceability but leave the refund
    -- unprocessed so a retry can re-fire it.
    UPDATE refunds
      SET chip_refund_id = COALESCE(p_chip_refund_id, chip_refund_id),
          failed_at      = COALESCE(failed_at, now())
      WHERE id = p_refund_id;
  END IF;

  RETURN jsonb_build_object(
    'refund_id', v_refund.id,
    'registration_id', v_refund.registration_id,
    'already_processed', false,
    'settled', v_settled,
    'newly_settled', v_settled,
    'newly_failed', NOT p_paid AND v_refund.failed_at IS NULL
  );
END;
$function$;

-- =============================================
-- SETTLE BANK ACCOUNT VERIFICATION
-- Records CHIP Send's verdict on a registered payout recipient (#519). Called by
-- two paths that must agree, both classifying through chipBankAccountOutcome:
--   * registerOrganizationBankAccount, when POST /send/bank_accounts already
--     answers `verified` synchronously;
--   * the CHIP Send webhook, on a bank-account status event.
-- Either may arrive first, or both, or the webhook twice. So:
--   * the row is locked FOR UPDATE, serializing the two paths;
--   * a row that is no longer 'pending' is terminal and the call is a no-op
--     ({"already_processed": true}) — a verdict is never overwritten. A changed
--     account gets a NEW row (set_organization_bank_account supersedes), so
--     there is never a legitimate reason to flip verified ↔ rejected in place.
--
--   p_verified = true  → status 'verified', verified_at stamped, reason cleared,
--                        or 'name_mismatch' when p_name_matched is false
--                        (#374): the bank's holder name (recorded in
--                        bank_holder_name) isn't who the money is for, so an
--                        admin reviews it (review_bank_account_name).
--   p_verified = false → status 'rejected' with p_reason (or a generic reason;
--                        the organizer is shown it, so it must not be blank).
-- p_chip_bank_account_id is recorded when given and never cleared by a NULL.
--
-- Superseded rows (is_active = false) are still settled — the verdict is history
-- worth keeping — but `is_active` is returned so the caller can skip telling the
-- organizer about an account they have already replaced.
--
-- Player prize accounts (player_bank_accounts, #523) go through the same CHIP
-- registration and settle here too. The id is looked up in the organization
-- table first and the player table second; the ids are uuids, so one can't be
-- in both. `owner` says which it was: 'organization' (organization_id set) or
-- 'player' (user_id set).
-- =============================================
CREATE OR REPLACE FUNCTION settle_bank_account_verification(
  p_bank_account_id      uuid,
  p_chip_bank_account_id bigint,
  p_verified             boolean,
  p_reason               text    DEFAULT NULL,
  p_bank_holder_name     text    DEFAULT NULL,
  p_name_matched         boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_default_reason CONSTANT text := 'The bank could not verify these account details.';
  v_owner       text;
  v_org_id      uuid;
  v_player_id     uuid;
  v_status      bank_account_status;
  v_is_active   boolean;
  v_bank_name   varchar(255);
  v_reviewed_at timestamptz;
  v_new_name    varchar(255) := left(NULLIF(btrim(p_bank_holder_name), ''), 255);
  v_reason      text := COALESCE(NULLIF(btrim(p_reason), ''), c_default_reason);
  v_new_status  bank_account_status;
BEGIN
  SELECT 'organization', organization_id, NULL::uuid, status, is_active,
         bank_holder_name, name_reviewed_at
    INTO v_owner, v_org_id, v_player_id, v_status, v_is_active, v_bank_name, v_reviewed_at
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND THEN
    SELECT 'player', NULL::uuid, player_id, status, is_active,
           bank_holder_name, name_reviewed_at
      INTO v_owner, v_org_id, v_player_id, v_status, v_is_active, v_bank_name, v_reviewed_at
      FROM player_bank_accounts
      WHERE id = p_bank_account_id
      FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    v_status = 'pending'
    OR (v_status = 'name_mismatch' AND v_bank_name IS NULL AND v_reviewed_at IS NULL
        AND p_verified AND v_new_name IS NOT NULL)
  ) THEN
    -- The verdict stands, but a holder name it was settled without is still
    -- worth keeping.
    IF v_bank_name IS NULL AND v_new_name IS NOT NULL THEN
      IF v_owner = 'organization' THEN
        UPDATE organization_bank_accounts SET bank_holder_name = v_new_name WHERE id = p_bank_account_id;
      ELSE
        UPDATE player_bank_accounts SET bank_holder_name = v_new_name WHERE id = p_bank_account_id;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'owner',             v_owner,
      'organization_id',   v_org_id,
      'player_id',         v_player_id,
      'already_processed', true,
      'verified',          v_status = 'verified',
      'status',            v_status,
      'is_active',         v_is_active
    );
  END IF;

  v_new_status := CASE
    WHEN NOT p_verified THEN 'rejected'
    WHEN p_name_matched THEN 'verified'
    ELSE 'name_mismatch'
  END::bank_account_status;

  IF v_owner = 'organization' THEN
    UPDATE organization_bank_accounts
      SET status               = v_new_status,
          verified_at          = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason     = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
          bank_holder_name     = COALESCE(v_new_name, bank_holder_name),
          chip_bank_account_id = COALESCE(p_chip_bank_account_id, chip_bank_account_id)
      WHERE id = p_bank_account_id;
  ELSE
    UPDATE player_bank_accounts
      SET status               = v_new_status,
          verified_at          = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason     = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
          bank_holder_name     = COALESCE(v_new_name, bank_holder_name),
          chip_bank_account_id = COALESCE(p_chip_bank_account_id, chip_bank_account_id)
      WHERE id = p_bank_account_id;
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'owner',             v_owner,
    'organization_id',   v_org_id,
    'player_id',         v_player_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         v_is_active
  );
END;
$$;

-- =============================================
-- REVIEW BANK ACCOUNT NAME
-- =============================================
-- An admin confirms a 'name_mismatch' account ('verified') or rejects it
-- ('rejected'), with a note either way (#374). Who decided and why stays on
-- the row (name_reviewed_by / _at / _note) and in its audit trail. Only the
-- active row can be reviewed (#704): every payout and prize check reads the
-- active row only, and the queue at /admin/bank-accounts lists active rows. A
-- superseded row keeps 'name_mismatch': that is what CHIP said about it.
--
-- Refuses with:
--   P0002            no such bank account
--   NOT_UNDER_REVIEW (P0001) the account isn't 'name_mismatch' (already
--                    decided, or never needed review)
--   SUPERSEDED       (P0001) the owner has replaced the account since
--   NOTE_REQUIRED    (P0001) a blank note
--   22023            an action other than 'confirm' or 'reject'
CREATE OR REPLACE FUNCTION review_bank_account_name(
  p_bank_account_id uuid,
  p_reviewer_id     uuid,
  p_action          text,
  p_note            text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner      text;
  v_org_id     uuid;
  v_player_id    uuid;
  v_status     bank_account_status;
  v_is_active  boolean;
  v_note       text := NULLIF(btrim(p_note), '');
  v_new_status bank_account_status;
BEGIN
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');
  IF p_action IS NULL OR p_action NOT IN ('confirm', 'reject') THEN
    RAISE EXCEPTION 'action must be confirm or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'NOTE_REQUIRED: say why the account is confirmed or rejected'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT 'organization', organization_id, NULL::uuid, status, is_active
    INTO v_owner, v_org_id, v_player_id, v_status, v_is_active
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND THEN
    SELECT 'player', NULL::uuid, player_id, status, is_active
      INTO v_owner, v_org_id, v_player_id, v_status, v_is_active
      FROM player_bank_accounts
      WHERE id = p_bank_account_id
      FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  IF v_status <> 'name_mismatch' THEN
    RAISE EXCEPTION 'NOT_UNDER_REVIEW: this account is %, not awaiting a name review', v_status
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_is_active THEN
    RAISE EXCEPTION 'SUPERSEDED: the owner has replaced this account since'
      USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE p_action WHEN 'confirm' THEN 'verified' ELSE 'rejected' END::bank_account_status;

  IF v_owner = 'organization' THEN
    UPDATE organization_bank_accounts
      SET status           = v_new_status,
          verified_at      = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
          name_reviewed_by = p_reviewer_id,
          name_reviewed_at = now(),
          name_review_note = v_note
      WHERE id = p_bank_account_id;
  ELSE
    UPDATE player_bank_accounts
      SET status           = v_new_status,
          verified_at      = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
          name_reviewed_by = p_reviewer_id,
          name_reviewed_at = now(),
          name_review_note = v_note
      WHERE id = p_bank_account_id;
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'owner',             v_owner,
    'organization_id',   v_org_id,
    'player_id',         v_player_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         v_is_active
  );
END;
$$;

-- =============================================
-- AVAILABLE PAYOUT
-- The single source of truth for how much may leave for a tournament right now,
-- used by every call site (queue, execute, dashboards):
--
--   net_payout_cents - payouts still in flight
--
-- net_payout_cents already nets fees, refunds and PAID payouts, but the view only
-- knows the ledger, so it cannot see a payout that has been queued or sent and not
-- yet settled. Subtracting those here closes that double-spend window.
-- p_exclude_payout_id lets a payout ask "how much is available to ME".
--
-- No prize term: prizes are never funded from this money.
-- =============================================
CREATE OR REPLACE FUNCTION available_payout_cents(
  p_tournament_id     uuid,
  p_exclude_payout_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT GREATEST(
    0,
    COALESCE((
      SELECT SUM(s.net_payout_cents)
      FROM tournament_payout_summary s
      WHERE s.tournament_id = p_tournament_id
    ), 0)
    - COALESCE((
      SELECT SUM(p.amount_cents)
      FROM payouts p
      WHERE p.tournament_id = p_tournament_id
        AND p.approval <> 'rejected'
        AND p.status IN ('pending', 'processing')
        AND p.id IS DISTINCT FROM p_exclude_payout_id
    ), 0)
  )::integer;
$$;

-- =============================================
-- TOURNAMENT PAYOUT BLOCK
-- Why no money may leave for this tournament right now, or NULL if it may:
-- cancelled, a cancellation under review, or a player refund still unsettled.
-- Cancellation refunds every player their full gross, so paying the organizer
-- while one is possible risks money the platform then can't fund.
--
-- Checked when a payout is queued and again just before it is sent, because a
-- payout can wait days for budget.
-- =============================================
CREATE OR REPLACE FUNCTION tournament_payout_block_reason(p_tournament_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p_tournament_id)
      THEN 'tournament_not_found'
    WHEN EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p_tournament_id AND t.status = 'cancelled')
      THEN 'tournament_cancelled'
    WHEN EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
    )
      THEN 'cancellation_pending'
    WHEN EXISTS (
      SELECT 1 FROM tournament_reschedule_requests q
      WHERE q.tournament_id = p_tournament_id
        AND (q.status = 'pending' OR (q.status = 'approved' AND q.choice_deadline > now()))
    )
      THEN 'reschedule_pending'
    WHEN EXISTS (
      SELECT 1 FROM refunds rf
      JOIN registrations r ON r.id = rf.registration_id
      WHERE r.tournament_id = p_tournament_id
        AND rf.processed_at IS NULL
    )
      THEN 'refund_pending'
    WHEN EXISTS (
      SELECT 1 FROM chargebacks cb
      WHERE cb.tournament_id = p_tournament_id
        AND cb.status = 'open'
        AND cb.checkout_attempt_id IS NOT NULL
    )
      THEN 'chargeback_open'
  END;
$$;

-- =============================================
-- QUEUE PAYOUT
-- Creates the row that reserves the money; executePayout (src/services/payouts/
-- execute.ts) sends it, because a network call can't run in this transaction.
--
-- Takes a tournament-row lock so concurrent callers serialize, resolves the
-- recipient (the ACCEPTED beneficiary, else the organizing org), refuses anything
-- blocked or ineligible, and refuses an amount above what is available. A NULL
-- p_amount_cents means all of it. Returns the new id, or NULL when a live automatic
-- payout already exists, so a re-run of the sweep is a no-op rather than an error.
--
-- Automatic only. An early payout needs a reason, a request_seq and a review, all
-- of which belong to request_early_payout.
--
-- Failures RAISE P0001 with a stable sentinel prefix for the route to map.
-- =============================================


CREATE OR REPLACE FUNCTION queue_payout(p_tournament_id uuid, p_amount_cents integer, p_requested_by uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_blocked    text;
  v_recipient  uuid;
  v_problem    text;
  v_bank_id    uuid;
  v_available  integer;
  v_amount     integer;
  v_id         uuid;
BEGIN
  -- The payout sweep queues with no actor; an admin's request names the admin.
  IF p_requested_by IS NOT NULL THEN
    PERFORM assert_platform_permission(p_requested_by, 'platform.manage');
  END IF;
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  v_blocked := tournament_payout_block_reason(p_tournament_id);
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: %', v_blocked USING ERRCODE = 'P0001';
  END IF;

  -- The full payout waits for the end; money before it is an early payout,
  -- with its cap and review.
  IF tournament_end_instant(p_tournament_id) > now() THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: tournament_not_ended' USING ERRCODE = 'P0001';
  END IF;

  -- Checked before the amount: with an automatic payout in progress, "already
  -- queued" is the true answer, not "below the minimum". A paid one doesn't stop
  -- another: what is left is a top-up.
  IF EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.kind = 'automatic'
      AND p.status IN ('pending', 'processing')
  ) THEN
    RETURN NULL;
  END IF;

  v_recipient := CASE
    WHEN v_tournament.beneficiary_accepted_at IS NOT NULL
      THEN v_tournament.beneficiary_organization_id
    ELSE v_tournament.organization_id
  END;

  v_available := available_payout_cents(p_tournament_id);

  IF p_amount_cents > v_available THEN
    RAISE EXCEPTION 'PAYOUT_EXCEEDS_AVAILABLE: % cents requested, % cents is available',
      p_amount_cents, v_available
      USING ERRCODE = 'P0001';
  END IF;

  v_amount := COALESCE(p_amount_cents, v_available);

  IF v_amount < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents is payable, the minimum is %',
      v_amount, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;

  v_problem := payout_recipient_problem(v_recipient);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_RECIPIENT_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
  END IF;

  SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_recipient AND b.is_active AND b.status = 'verified';

  INSERT INTO payouts (
    tournament_id, organization_id, recipient_organization_id, bank_account_id,
    kind, amount_cents, approval, requested_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, v_recipient, v_bank_id,
    'automatic', v_amount, 'approved', p_requested_by
  )
  ON CONFLICT (tournament_id) WHERE (kind = 'automatic' AND status IN ('pending', 'processing')) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE payouts
    SET superseded_by = v_id
    WHERE tournament_id = p_tournament_id
      AND kind = 'automatic'
      AND status = 'failed'
      AND superseded_by IS NULL;

  RETURN v_id;
END;
$function$;

-- =============================================
-- EARLY PAYOUT CAP
-- How much may be paid early for a tournament right now, with the arithmetic laid
-- out so the admin review page can show why the ceiling is what it is:
--
--   ceiling = FLOOR(net_revenue * EARLY_PAYOUT_MAX_PCT / 100)
--   cap     = LEAST(available, ceiling - early payouts already committed)
--
-- "Committed" is every early payout awaiting review, in flight or paid (its settled
-- amount once paid). Rejected and failed ones moved no money. p_exclude_payout_id
-- is the request under review, which must not count against itself.
-- =============================================
CREATE OR REPLACE FUNCTION early_payout_cap(
  p_tournament_id     uuid,
  p_exclude_payout_id uuid DEFAULT NULL
)
RETURNS TABLE (
  net_revenue_cents     bigint,
  paid_payouts_cents    bigint,
  live_refund_cents     bigint,
  max_pct               integer,
  ceiling_cents         bigint,
  early_committed_cents bigint,
  available_cents       integer,
  cap_cents             integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH figures AS (
    SELECT
      COALESCE((
        SELECT SUM(s.net_revenue_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = p_tournament_id
      ), 0)::bigint AS net_revenue,
      COALESCE((
        SELECT SUM(s.total_payouts_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = p_tournament_id
      ), 0)::bigint AS paid_payouts,
      -- Refunds not yet settled. Any of these blocks an early payout outright, but
      -- the reviewer should see how much is at stake.
      COALESCE((
        SELECT SUM(rf.refund_amount_cents) FROM refunds rf
        JOIN registrations r ON r.id = rf.registration_id
        WHERE r.tournament_id = p_tournament_id
          AND rf.processed_at IS NULL
      ), 0)::bigint AS live_refunds,
      -- Mirrors EARLY_PAYOUT_MAX_PCT in src/services/payouts/constants.ts.
      50 AS pct,
      COALESCE((
        SELECT SUM(CASE WHEN p.status = 'paid'
                        THEN COALESCE(p.settled_amount_cents, p.amount_cents)
                        ELSE p.amount_cents END)
        FROM payouts p
        WHERE p.tournament_id = p_tournament_id
          AND p.kind = 'early'
          AND p.approval <> 'rejected'
          AND p.status <> 'failed'
          AND p.id IS DISTINCT FROM p_exclude_payout_id
      ), 0)::bigint AS committed,
      available_payout_cents(p_tournament_id, p_exclude_payout_id) AS available
  )
  SELECT
    f.net_revenue,
    f.paid_payouts,
    f.live_refunds,
    f.pct,
    GREATEST(0, FLOOR(f.net_revenue * f.pct / 100.0))::bigint,
    f.committed,
    f.available,
    GREATEST(0, LEAST(f.available::bigint, FLOOR(f.net_revenue * f.pct / 100.0)::bigint - f.committed))::integer
  FROM figures f;
$$;

-- =============================================
-- EARLY PAYOUT PROBLEM
-- Why an early payout cannot be requested (or approved) for this tournament right
-- now, or NULL if it can. One definition shared by request_early_payout,
-- review_payout_request and the organizer's payout overview, so the dashboard
-- explains a refusal before the organizer hits it. In order:
--
--   tournament_not_found, tournament_cancelled, tournament_not_published
--   registration_open        registration_closed_at unset or still in the future
--   beneficiary_set          third-party payouts are final-only: the organizing org
--                            would owe the claw-back on money that went elsewhere
--   cancellation_pending, refund_pending      (tournament_payout_block_reason)
--   organization_not_approved, entity_type_missing, agreement_not_current,
--   bank_account_not_verified                 (payout_recipient_problem)
--   early_payout_limit_reached   both request_seq slots are held
--   early_payout_in_flight       another early request is awaiting review or in flight
--   nothing_payable_early        the cap is below MIN_PAYOUT_CENTS
--
-- p_exclude_payout_id is the request under review: its own slot, reservation and
-- liveness must not count against it.
-- =============================================
CREATE OR REPLACE FUNCTION early_payout_problem(
  p_tournament_id     uuid,
  p_exclude_payout_id uuid DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_problem    text;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id;

  IF NOT FOUND THEN
    RETURN 'tournament_not_found';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RETURN 'tournament_cancelled';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RETURN 'tournament_not_published';
  END IF;
  IF v_tournament.beneficiary_organization_id IS NOT NULL THEN
    RETURN 'beneficiary_set';
  END IF;

  v_problem := tournament_payout_block_reason(p_tournament_id);
  IF v_problem IS NOT NULL THEN
    RETURN v_problem;
  END IF;

  v_problem := payout_recipient_problem(v_tournament.organization_id);
  IF v_problem IS NOT NULL THEN
    RETURN v_problem;
  END IF;

  IF (
    SELECT count(DISTINCT p.request_seq)
    FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.kind = 'early'
      AND p.approval <> 'rejected'
      AND p.status <> 'failed'
      AND p.id IS DISTINCT FROM p_exclude_payout_id
  ) >= 2 THEN
    RETURN 'early_payout_limit_reached';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.kind = 'early'
      AND p.approval <> 'rejected'
      AND p.status IN ('pending', 'processing')
      AND p.id IS DISTINCT FROM p_exclude_payout_id
  ) THEN
    RETURN 'early_payout_in_flight';
  END IF;

  IF (SELECT c.cap_cents FROM early_payout_cap(p_tournament_id, p_exclude_payout_id) c) < c_min_payout_cents THEN
    RETURN 'nothing_payable_early';
  END IF;

  RETURN NULL;
END;
$$;

-- =============================================
-- REQUEST EARLY PAYOUT
-- An organizer asks for part of a tournament's net revenue before the automatic
-- payout, up to EARLY_PAYOUT_MAX_PCT of it, at most twice. The row is created
-- `pending` review and reserves its amount at once (available_payout_cents counts
-- pending rows), so nothing else can promise the same money while it waits.
--
-- Takes the tournament-row lock first, the assert_tournament_capacity idiom, so
-- concurrent requests serialize and the slot count below can't race. Checks the
-- actor's payout.request itself as a backstop to the route.
--
-- request_seq is the lowest free slot. Rejected and failed requests hold none
-- (see uniq_early_payout_seq_per_tournament), so a typo'd amount the admin turns
-- down, or a transfer the bank bounces, doesn't cost the organizer a request. A
-- failed request taking the same seq is linked to this one via superseded_by.
--
-- Failures RAISE P0001 with a stable sentinel prefix for the route to map:
--   EARLY_PAYOUT_NOT_ALLOWED: <early_payout_problem code>
--   EARLY_PAYOUT_EXCEEDS_CAP: <n> cents requested, <m> cents can be paid early
--   PAYOUT_BELOW_MINIMUM:     <n> cents requested, the minimum is <m>
--   EARLY_PAYOUT_INVALID:     a missing reason or a non-positive amount
-- =============================================


CREATE OR REPLACE FUNCTION public.request_early_payout(p_tournament_id uuid, p_user_id uuid, p_amount_cents integer, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_problem    text;
  v_cap        integer;
  v_seq        smallint;
  v_bank_id    uuid;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: the amount must be a positive number of cents'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: a reason is required' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.organization_id, 'payout.request', 'PAYOUT_FORBIDDEN');
  v_problem := early_payout_problem(p_tournament_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
  END IF;
  SELECT c.cap_cents INTO v_cap FROM early_payout_cap(p_tournament_id) c;
  IF p_amount_cents > v_cap THEN
    RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',
      p_amount_cents, v_cap
      USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents requested, the minimum is %',
      p_amount_cents, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;
  -- early_payout_problem has already refused when both slots are held.
  SELECT s INTO v_seq
    FROM generate_series(1, 2) s
    WHERE NOT EXISTS (
      SELECT 1 FROM payouts p
      WHERE p.tournament_id = p_tournament_id
        AND p.kind = 'early'
        AND p.approval <> 'rejected'
        AND p.status <> 'failed'
        AND p.request_seq = s
    )
    ORDER BY s
    LIMIT 1;
  SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_tournament.organization_id AND b.is_active AND b.status = 'verified';
  INSERT INTO payouts (
    tournament_id, organization_id, recipient_organization_id, bank_account_id,
    kind, request_seq, amount_cents, approval, reason, requested_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, v_tournament.organization_id, v_bank_id,
    'early', v_seq, p_amount_cents, 'pending', btrim(p_reason), p_user_id
  )
  RETURNING id INTO v_id;
  -- This request is the retry of a failed one in the same slot, if there is one.
  UPDATE payouts
    SET superseded_by = v_id
    WHERE tournament_id = p_tournament_id
      AND kind = 'early'
      AND request_seq = v_seq
      AND status = 'failed'
      AND superseded_by IS NULL;
  RETURN v_id;
END;
$function$;

-- =============================================
-- REVIEW PAYOUT REQUEST
-- A platform admin approves or rejects an early payout request. Modelled on
-- review_tournament_cancellation: the row is locked, a missing one is P0002 and
-- one already reviewed is P0001 (PAYOUT_ALREADY_REVIEWED).
--
-- Approve re-runs every check request_early_payout made, because days may have
-- passed: a cancellation may now be pending, refunds may have landed, the
-- organizer may have lapsed on the agreement, availability may have collapsed.
-- The request's own reservation and slot are excluded so it isn't counted against
-- itself. A refusal raises the same sentinels as request_early_payout and leaves
-- the request pending, so the admin can reject it with a reason instead.
--
-- Approve does NOT move money. A network call can't run in this transaction (the
-- same constraint as review_tournament_cancellation), so it only sets
-- approval='approved', leaving status 'pending', and the route fires
-- executePayout afterwards, best-effort. The bank account is re-snapshotted here:
-- if the organizer replaced theirs while the request waited, the new verified one
-- is where they want the money, and the old one would only fail at send time.
--
-- Reject unlinks any failed request this one had superseded, so that row reads as
-- un-retried again; the slot itself was never held (see
-- uniq_early_payout_seq_per_tournament).
--
-- Locks the tournament before the payout, the same order as request_early_payout,
-- so the two can't deadlock.
-- =============================================
CREATE OR REPLACE FUNCTION review_payout_request(
  p_payout_id        uuid,
  p_reviewer_id      uuid,
  p_action           text,
  p_rejection_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_payout        payouts;
  v_problem       text;
  v_cap           integer;
  v_bank_id       uuid;
  v_new_approval  approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM payouts WHERE id = p_payout_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout % not found', p_payout_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  -- Automatic payouts are created approved, so they land here too.
  IF v_payout.approval <> 'pending' THEN
    RAISE EXCEPTION 'PAYOUT_ALREADY_REVIEWED: payout % already reviewed', p_payout_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    v_problem := early_payout_problem(v_payout.tournament_id, p_payout_id);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';
    END IF;

    SELECT c.cap_cents INTO v_cap FROM early_payout_cap(v_payout.tournament_id, p_payout_id) c;
    IF v_payout.amount_cents > v_cap THEN
      RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',
        v_payout.amount_cents, v_cap
        USING ERRCODE = 'P0001';
    END IF;

    -- early_payout_problem guarantees there is one.
    SELECT b.id INTO v_bank_id
      FROM organization_bank_accounts b
      WHERE b.organization_id = v_payout.recipient_organization_id AND b.is_active AND b.status = 'verified';

    v_new_approval := 'approved';
    UPDATE payouts
      SET approval        = v_new_approval,
          reviewed_by     = p_reviewer_id,
          reviewed_at     = v_reviewed_at,
          bank_account_id = v_bank_id
      WHERE id = p_payout_id;
  ELSE
    v_new_approval := 'rejected';
    UPDATE payouts
      SET approval         = v_new_approval,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_payout_id;

    UPDATE payouts SET superseded_by = NULL WHERE superseded_by = p_payout_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_payout.id,
    'tournament_id',   v_payout.tournament_id,
    'organization_id', v_payout.organization_id,
    'amount_cents',    v_payout.amount_cents,
    'approval',        v_new_approval,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

-- =============================================
-- CLAIM PAYOUT SEND
-- executePayout calls this immediately before it asks CHIP for the transfer. It
-- re-checks the blocks and moves the row from 'pending' to 'processing' in one
-- step, under the same tournament lock that review_tournament_cancellation takes.
-- Without that lock, a cancellation could be approved after executePayout's own
-- block check but before CHIP is called, and both the refunds and the transfer
-- would go ahead. With it, one of two things happens: the claim sees the
-- cancellation and refuses, or the cancellation sees 'processing' and refuses.
--
-- 'processing' with no chip_send_instruction_id means the row has been claimed
-- and CHIP may or may not have created the instruction. executePayout resumes
-- such a row by sending again: `reference` dedupes the transfer, so a second send
-- returns the existing instruction instead of paying twice. The row goes back to
-- 'pending' only when CHIP definitely refused the send.
--
-- Returns NULL once the row is claimed. Otherwise returns why it wasn't: a
-- tournament_payout_block_reason code, or 'not_claimable' when the row is
-- missing, unapproved, settled or already claimed.
-- =============================================
CREATE OR REPLACE FUNCTION claim_payout_send(p_payout_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_payout        payouts;
  v_block         text;
BEGIN
  SELECT tournament_id INTO v_tournament_id FROM payouts WHERE id = p_payout_id;
  IF NOT FOUND THEN
    RETURN 'not_claimable';
  END IF;

  -- Tournament first, then the payout: the lock order every payout function uses.
  PERFORM 1 FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  IF v_payout.processed_at IS NOT NULL
     OR v_payout.approval <> 'approved'
     OR v_payout.status <> 'pending' THEN
    RETURN 'not_claimable';
  END IF;

  v_block := tournament_payout_block_reason(v_tournament_id);
  IF v_block IS NOT NULL THEN
    RETURN v_block;
  END IF;

  UPDATE payouts SET status = 'processing' WHERE id = p_payout_id;
  RETURN NULL;
END;
$$;

-- =============================================
-- SETTLE PAYOUT (idempotent, keyed by a specific payout row)
-- The settle_refund twin, called by both the sync response and the webhook:
--   paid  → the money left: book one type='organizer_payout' ledger row, which is
--           what drains net_payout_cents, then stamp the payout paid/processed.
--   !paid → record why, status 'failed', processed. No ledger row.
--   already processed → no-op, reported back.
--
-- ⚠️ DELIBERATE DIVERGENCE from settle_refund, which leaves a failed refund
-- unprocessed for a retry on the same row. A failed payout is TERMINAL and a retry is
-- a NEW row, linked via superseded_by. CHIP Send dedupes on `reference` (our row
-- id), so re-sending the same row after a hard failure would return the FAILED
-- instruction forever. Do not "fix" this to match refunds.
--
-- The ledger row always carries the ORGANIZING org, even when a beneficiary was
-- paid: tournament_payout_summary groups on it, so anything else would leave the
-- organizer's balance undrained.
--
-- "Real money wins", as in settle_checkout_attempt: if more was settled than
-- was available (a refund landed while the transfer was in flight), the row is
-- booked anyway and over_payout comes back true for loud logging. The money has
-- physically left, and refusing to record it would make the ledger lie.
--
-- A late 'paid' on a 'failed' payout is booked the same way (#1004): it flips
-- to 'paid', books its ledger row and sets settled_amount_cents, and
-- paid_after_failed comes back true. If it was retried (superseded_by), the
-- retry is no longer needed: one still awaiting review is rejected with a
-- reason saying so, and one approved but not sent is failed with
-- failure_reason 'superseded_by_late_paid'. A retry already being sent (or
-- sent) is left alone and reported (retry_status) so the admins can recover
-- the second transfer.
-- =============================================


CREATE OR REPLACE FUNCTION public.settle_payout(p_payout_id uuid, p_chip_send_instruction_id bigint, p_paid boolean, p_amount_cents integer DEFAULT NULL::integer, p_receipt_url text DEFAULT NULL::text, p_failure_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_payout      payouts;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_payout boolean := false;
  v_late        boolean := false;
  v_retry       payouts;
  v_retry_was   payout_status;
BEGIN
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout % not found', p_payout_id USING ERRCODE = 'P0002';
  END IF;

  IF v_payout.processed_at IS NOT NULL THEN
    IF NOT (p_paid AND v_payout.status = 'failed') THEN
      RETURN jsonb_build_object(
        'payout_id',         v_payout.id,
        'tournament_id',     v_payout.tournament_id,
        'already_processed', true,
        'settled',           true,
        'paid',              v_payout.status = 'paid',
        'paid_after_failed', false
      );
    END IF;

    -- CHIP sent it after all. Book it, and stop a retry that hasn't gone out.
    v_late := true;
    IF v_payout.superseded_by IS NOT NULL THEN
      SELECT * INTO v_retry FROM payouts WHERE id = v_payout.superseded_by FOR UPDATE;
      v_retry_was := v_retry.status;
      IF v_retry.status = 'pending' AND v_retry.approval = 'pending' THEN
        UPDATE payouts
          SET approval         = 'rejected',
              reviewed_at      = now(),
              rejection_reason = 'The earlier transfer for this payout went through after all.'
          WHERE id = v_retry.id;
      ELSIF v_retry.status = 'pending' THEN
        UPDATE payouts
          SET status         = 'failed',
              failure_reason = 'superseded_by_late_paid',
              processed_at   = now()
          WHERE id = v_retry.id;
      END IF;
    END IF;
  END IF;

  v_instruction := COALESCE(p_chip_send_instruction_id, v_payout.chip_send_instruction_id);

  IF p_paid THEN
    IF v_instruction IS NULL THEN
      RAISE EXCEPTION 'payout % settled as paid with no send instruction id', p_payout_id
        USING ERRCODE = 'P0001';
    END IF;

    v_settled := COALESCE(p_amount_cents, v_payout.amount_cents);
    IF v_settled <= 0 THEN
      RAISE EXCEPTION 'payout % settled with a non-positive amount (%)', p_payout_id, v_settled
        USING ERRCODE = 'P0001';
    END IF;

    v_over_payout := v_settled > available_payout_cents(v_payout.tournament_id, p_payout_id);

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, status, paid_at
    ) VALUES (
      'organizer_payout', v_payout.tournament_id, NULL, v_payout.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE payouts
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
          chip_send_instruction_id = v_instruction,
          chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
          failure_reason           = NULL,
          processed_at             = now(),
          -- A retry stopped above no longer holds the slot; this payout does.
          superseded_by            = CASE WHEN v_retry_was = 'pending' THEN NULL ELSE superseded_by END
      WHERE id = p_payout_id;
  ELSE
    UPDATE payouts
      SET status                   = 'failed',
          chip_send_instruction_id = v_instruction,
          failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
          processed_at             = now()
      WHERE id = p_payout_id;
  END IF;

  RETURN jsonb_build_object(
    'payout_id',         v_payout.id,
    'tournament_id',     v_payout.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_payout',       v_over_payout,
    'paid_after_failed', v_late,
    'retry_payout_id',   v_retry.id,
    'retry_status',      v_retry_was
  );
END;
$function$;

-- =============================================
-- PAYOUT READ HELPERS
-- Encapsulate the joins for the payout pages, the way
-- list_unfired_cancellation_refunds does for the refund sweep, and answer "how much
-- is available" through available_payout_cents rather than re-deriving it.
-- =============================================

-- Per-tournament payout position for one organization: the tournaments it
-- organized, plus those whose payout it has accepted as beneficiary. Drafts have no
-- money to show. recipient_problem is surfaced so that a recipient which has lapsed
-- (agreement bumped, bank account replaced) shows up on both dashboards instead of
-- failing silently in the sweep. early_payout_cap_cents / early_payout_problem
-- answer "can we ask for money early, and how much".
CREATE OR REPLACE FUNCTION list_organization_payout_overview(p_org_id uuid)
RETURNS TABLE (
  tournament_id              uuid,
  tournament_name            varchar(255),
  tournament_status          tournament_status,
  organizing_organization_id uuid,
  organizing_organization    varchar(255),
  recipient_organization_id  uuid,
  recipient_organization     varchar(255),
  is_beneficiary             boolean,
  net_revenue_cents          bigint,
  paid_payouts_cents         bigint,
  available_cents            integer,
  early_requests_used        integer,
  recipient_problem          text,
  early_payout_cap_cents     integer,
  early_payout_problem       text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH visible AS (
    SELECT t.*,
           CASE WHEN t.beneficiary_accepted_at IS NOT NULL
                THEN t.beneficiary_organization_id
                ELSE t.organization_id
           END AS recipient_id
    FROM tournaments t
    WHERE t.status <> 'draft'
      AND (
        t.organization_id = p_org_id
        OR (t.beneficiary_organization_id = p_org_id AND t.beneficiary_accepted_at IS NOT NULL)
      )
  )
  SELECT
    v.id,
    v.name,
    v.status,
    v.organization_id,
    organizer.name,
    v.recipient_id,
    recipient.name,
    v.organization_id IS DISTINCT FROM p_org_id,
    COALESCE(s.net_revenue_cents, 0),
    COALESCE(s.total_payouts_cents, 0),
    available_payout_cents(v.id),
    -- The slots uniq_early_payout_seq_per_tournament holds: rejected and failed
    -- requests moved no money, so they don't count.
    (
      SELECT count(DISTINCT p.request_seq)::integer
      FROM payouts p
      WHERE p.tournament_id = v.id AND p.kind = 'early'
        AND p.approval <> 'rejected' AND p.status <> 'failed'
    ),
    payout_recipient_problem(v.recipient_id),
    -- So the dashboard can offer an early payout, or say why it can't, before
    -- the organizer tries.
    (SELECT c.cap_cents FROM early_payout_cap(v.id) c),
    early_payout_problem(v.id)
  FROM visible v
  LEFT JOIN organizations organizer ON organizer.id = v.organization_id
  LEFT JOIN organizations recipient ON recipient.id = v.recipient_id
  LEFT JOIN tournament_payout_summary s
    ON s.tournament_id = v.id AND s.organization_id = v.organization_id
  ORDER BY v.start_date DESC;
$$;

-- Nominations this organization can still accept. Once a player has paid the
-- nomination is frozen, and it can never be accepted, so it isn't offered.
CREATE OR REPLACE FUNCTION list_pending_payout_nominations(p_org_id uuid)
RETURNS TABLE (
  tournament_id           uuid,
  tournament_name         varchar(255),
  start_date              date,
  organizing_organization varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id, t.name, t.start_date, o.name
  FROM tournaments t
  LEFT JOIN organizations o ON o.id = t.organization_id
  WHERE t.beneficiary_organization_id = p_org_id
    AND t.beneficiary_accepted_at IS NULL
    AND t.status <> 'cancelled'
    AND NOT EXISTS (
      SELECT 1 FROM payments p
      WHERE p.tournament_id = t.id AND p.type = 'registration' AND p.status = 'paid'
    )
  ORDER BY t.start_date;
$$;

-- =============================================
-- TOURNAMENT END INSTANT
-- The instant a tournament is considered finished, as an absolute timestamptz.
-- The automatic payout is due PAYOUT_HOLD_DAYS after it.
--
-- end_date is a calendar date at the venue (tournaments.timezone), so its end is
-- local midnight at the close of that day. `timestamp AT TIME ZONE zone` reads a
-- wall-clock time in that zone, which makes this DST-safe and correct per
-- tournament: a GMT+9 venue ends an hour before a GMT+8 one with the same
-- end_date. Never compare against current_date instead: that is the server's
-- UTC date, eight hours off what a Malaysian organizer sees.
--
-- A tournament with a schedule (#524) ends when its last scheduled session
-- does: tournament_schedule_items.ends_at, an absolute instant, goes first in
-- the COALESCE, used only when it falls on end_date at the venue. Without a
-- schedule, the end of end_date is the fallback.
--
-- Not SECURITY DEFINER: it only reads tournaments, so it can run as the caller,
-- and that lets the planner inline it into list_payable_tournaments.
-- =============================================
CREATE OR REPLACE FUNCTION tournament_end_instant(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT max(s.ends_at)
       FROM tournament_schedule_items s
      WHERE s.tournament_id = t.id
     HAVING max(s.ends_at) >= (t.end_date::timestamp AT TIME ZONE t.timezone)
        AND max(s.ends_at) <= ((t.end_date + 1)::timestamp AT TIME ZONE t.timezone)),
    ((t.end_date + 1)::timestamp AT TIME ZONE t.timezone)
  )
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;

-- What a platform admin could pay out by hand right now: published tournaments with
-- at least the minimum available and no live automatic payout. Anything in the way
-- is returned rather than filtered out, so the admin can see why it can't be paid.
-- A tournament that hasn't ended is listed with the reason queue_payout gives
-- (tournament_not_ended, #1004): early money goes through request_early_payout
-- and its review.
CREATE OR REPLACE FUNCTION list_admin_payout_candidates()
RETURNS TABLE (
  tournament_id             uuid,
  tournament_name           varchar(255),
  end_date                  date,
  organizing_organization   varchar(255),
  recipient_organization_id uuid,
  recipient_organization    varchar(255),
  is_beneficiary            boolean,
  available_cents           integer,
  block_reason              text,
  recipient_problem         text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH candidates AS (
    SELECT t.*,
           available_payout_cents(t.id) AS available,
           CASE WHEN t.beneficiary_accepted_at IS NOT NULL
                THEN t.beneficiary_organization_id
                ELSE t.organization_id
           END AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = t.id AND p.kind = 'automatic' AND p.status IN ('pending', 'processing')
      )
  )
  SELECT
    c.id,
    c.name,
    c.end_date,
    organizer.name,
    c.recipient_id,
    recipient.name,
    c.recipient_id IS DISTINCT FROM c.organization_id,
    c.available,
    COALESCE(
      tournament_payout_block_reason(c.id),
      CASE WHEN tournament_end_instant(c.id) > now() THEN 'tournament_not_ended' END
    ),
    payout_recipient_problem(c.recipient_id)
  FROM candidates c
  LEFT JOIN organizations organizer ON organizer.id = c.organization_id
  LEFT JOIN organizations recipient ON recipient.id = c.recipient_id
  WHERE c.available >= 1000
  ORDER BY c.end_date;
$$;

-- =============================================
-- LIST PAYABLE TOURNAMENTS
-- The automatic payout sweep's work list (POST /api/v1/cron/payouts), encapsulating
-- the join the way list_unfired_cancellation_refunds does for refunds. A tournament
-- is payable when ALL of these hold:
--
--   * it is published (never draft, never cancelled);
--   * tournament_end_instant + p_hold_days has passed. One instant comparison, so
--     the sweep passes no calendar date and its schedule needs no timezone;
--   * nothing is in the way (tournament_payout_block_reason): no cancellation
--     under review and no player refund still unsettled;
--   * the recipient (the ACCEPTED beneficiary, else the organizing org) can be paid
--     (payout_recipient_problem): approved, entity type set, current agreement, an
--     active verified bank account with a CHIP id;
--   * no payout is in flight for it, of either kind. A rejected early request keeps
--     status 'pending' but reserves nothing, so it doesn't count;
--   * it has no live automatic payout (one not failed). A failed one is retried,
--     as queue_payout's superseded_by expects;
--   * at least p_min_cents is available.
--
-- The recipient and block rules are the same functions queue_payout applies, so a
-- listed tournament is one queue_payout accepts, barring a race it reports itself.
-- A tournament left off for a recipient problem is still shown, with the reason, by
-- list_admin_payout_candidates.
--
-- p_as_of is "now" for the deadline. Callers leave it to default; it exists so the
-- tests can stand at an exact instant either side of a deadline, which now()
-- (fixed for a whole transaction) doesn't allow.
-- =============================================


CREATE OR REPLACE FUNCTION list_payable_tournaments(
  p_hold_days integer,
  p_min_cents integer,
  p_as_of     timestamptz DEFAULT now()
)
RETURNS TABLE (
  tournament_id             uuid,
  tournament_name           varchar(255),
  recipient_organization_id uuid,
  end_instant               timestamptz,
  available_cents           integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ended AS (
    SELECT t.id,
           t.name,
           tournament_end_instant(t.id) AS end_instant,
           CASE WHEN t.beneficiary_accepted_at IS NOT NULL
                THEN t.beneficiary_organization_id
                ELSE t.organization_id
           END AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
      AND t.organization_id IS NOT NULL
  ),
  candidates AS (
    SELECT e.*, available_payout_cents(e.id) AS available
    FROM ended e
    WHERE e.end_instant + make_interval(days => p_hold_days) <= p_as_of
      AND tournament_payout_block_reason(e.id) IS NULL
      AND payout_recipient_problem(e.recipient_id) IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = e.id
          AND p.approval <> 'rejected'
          AND p.status IN ('pending', 'processing')
      )
  )
  SELECT c.id, c.name, c.recipient_id, c.end_instant, c.available
  FROM candidates c
  WHERE c.available >= p_min_cents
  ORDER BY c.end_instant, c.id;
$$;

-- =============================================
-- PLATFORM-MANAGED PRIZE POOL (#523)
-- Opt-in per tournament via prizes.distribution = 'platform'. The governing rule:
-- THE PLATFORM NEVER PAYS OUT PRIZE MONEY IT HAS NOT COLLECTED. Prize money is
-- ring-fenced from organizer revenue at every level: its own ledger types
-- (prize_funding in, player_prize out), its own balance in the summary view
-- (prize_pool_balance_cents, which net_payout_cents never reads), and a hard
-- funding check before any winner is paid.
--
--   funded    = prize_funding paid in                    (view)
--   paid out  = player_prize paid out                    (view)
--   balance   = funded - paid out                        prize_pool_balance_cents
--   reserved  = APPROVED awards not yet settled          (prize_awards)
--   available = balance - reserved                       available_prize_pool_cents
--
-- An award awaiting review reserves nothing; approving it is what commits the
-- money, under the tournament row lock, so two concurrent approvals can't both
-- see the same balance. The send then mirrors a payout: claim under the same
-- lock, CHIP Send with reference = award id, settle once (settle_prize_award).
--
-- Funds left over once every prize is settled (a category with no eligible
-- winner, a no-show) are returned to the funders, pro rata, by
-- queue_prize_pool_return (#610, PRIZE POOL RETURNS below), as section 9 of
-- the Organizer Agreement says.
-- =============================================

-- Total declared prize money in a tournaments.prizes document: every category
-- entry plus every special prize. The SQL twin of totalDeclaredPrizeCents
-- (src/lib/tournaments/prize-funding.ts): only JSON numbers count, anything
-- else is ignored rather than raising, as there.
CREATE OR REPLACE FUNCTION declared_prize_total_cents(p_prizes jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT SUM((e->>'amount_cents')::numeric)
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_prizes->'categories') = 'array'
                THEN p_prizes->'categories' ELSE '[]'::jsonb END) c,
         jsonb_array_elements(
           CASE WHEN jsonb_typeof(c->'entries') = 'array'
                THEN c->'entries' ELSE '[]'::jsonb END) e
    WHERE jsonb_typeof(e->'amount_cents') = 'number'
  ), 0)::integer
  + COALESCE((
    SELECT SUM((s->>'amount_cents')::numeric)
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_prizes->'special') = 'array'
                THEN p_prizes->'special' ELSE '[]'::jsonb END) s
    WHERE jsonb_typeof(s->'amount_cents') = 'number'
  ), 0)::integer;
$$;

-- The declared amount of one prize: a category's placed entry, or (p_place NULL)
-- a special prize by name. NULL when the tournament declares no such prize.
CREATE OR REPLACE FUNCTION declared_prize_amount_cents(
  p_prizes   jsonb,
  p_category text,
  p_place    text
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_place IS NULL THEN (
      SELECT (s->>'amount_cents')::integer
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_prizes->'special') = 'array'
                  THEN p_prizes->'special' ELSE '[]'::jsonb END) s
      WHERE btrim(s->>'name') = btrim(p_category)
        AND jsonb_typeof(s->'amount_cents') = 'number'
      LIMIT 1
    )
    ELSE (
      SELECT (e->>'amount_cents')::integer
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_prizes->'categories') = 'array'
                  THEN p_prizes->'categories' ELSE '[]'::jsonb END) c,
           jsonb_array_elements(
             CASE WHEN jsonb_typeof(c->'entries') = 'array'
                  THEN c->'entries' ELSE '[]'::jsonb END) e
      WHERE btrim(c->>'name') = btrim(p_category)
        AND btrim(e->>'place') = btrim(p_place)
        AND jsonb_typeof(e->'amount_cents') = 'number'
      LIMIT 1
    )
  END;
$$;

-- What returns are still in flight for a tournament: queued or fired, not
-- settled. Already counted against the pool, so nothing queues them twice.
CREATE OR REPLACE FUNCTION prize_returns_in_flight_cents(p_tournament_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(r.amount_cents), 0)::integer
  FROM prize_returns r
  WHERE r.tournament_id = p_tournament_id
    AND r.processed_at IS NULL;
$$;

-- Where a tournament's prize pool stands, in one row. Every caller (the
-- registration gate, the review guard, both dashboards) reads it from here.
CREATE OR REPLACE FUNCTION prize_pool_position(p_tournament_id uuid)
RETURNS TABLE (
  distribution         text,
  declared_cents       integer,
  funded_cents         integer,
  paid_out_cents       integer,
  balance_cents        integer,
  reserved_cents       integer,
  pending_review_cents integer,
  available_cents      integer,
  fully_funded         boolean,
  forfeited_cents      integer,
  returned_cents       integer,
  returning_cents      integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH t AS (
    SELECT COALESCE(tt.prizes->>'distribution', 'organizer') AS distribution,
           declared_prize_total_cents(tt.prizes) AS declared
    FROM tournaments tt
    WHERE tt.id = p_tournament_id
  ),
  ledger AS (
    SELECT COALESCE(SUM(s.total_prize_funding_cents - s.total_prize_charged_back_cents), 0)::integer AS funded,
           COALESCE(SUM(s.total_prizes_cents), 0)::integer         AS paid_out,
           COALESCE(SUM(s.total_prize_returned_cents), 0)::integer AS returned
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id
  ),
  awards AS (
    SELECT
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.approval = 'approved' AND a.status IN ('pending', 'processing')
      ), 0)::integer AS reserved,
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.approval = 'pending'
      ), 0)::integer AS pending_review,
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.forfeited_at IS NOT NULL
      ), 0)::integer AS forfeited
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
  ),
  in_flight_returns AS (
    SELECT prize_returns_in_flight_cents(p_tournament_id) AS in_flight
  )
  SELECT
    t.distribution,
    t.declared,
    l.funded,
    l.paid_out,
    l.funded - l.paid_out - l.returned,
    a.reserved,
    a.pending_review,
    GREATEST(0, l.funded - l.paid_out - l.returned - r.in_flight - a.reserved),
    t.distribution <> 'platform' OR l.funded >= t.declared,
    a.forfeited,
    l.returned,
    r.in_flight
  FROM t, ledger l, awards a, in_flight_returns r;
$$;

-- How much of the pool may still be committed to awards, optionally ignoring
-- one award's own reservation ("how much is available to ME").
CREATE OR REPLACE FUNCTION available_prize_pool_cents(
  p_tournament_id    uuid,
  p_exclude_award_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT GREATEST(
    0,
    COALESCE((
      SELECT SUM(s.prize_pool_balance_cents)
      FROM tournament_payout_summary s
      WHERE s.tournament_id = p_tournament_id
    ), 0)
    - prize_returns_in_flight_cents(p_tournament_id)
    - COALESCE((
      SELECT SUM(a.amount_cents)
      FROM prize_awards a
      WHERE a.tournament_id = p_tournament_id
        AND a.approval = 'approved'
        AND a.status IN ('pending', 'processing')
        AND a.id IS DISTINCT FROM p_exclude_award_id
    ), 0)
  )::integer;
$$;

-- THE REGISTRATION GATE. No player may register (or pay) for a
-- platform-distributed tournament until its pool is fully funded: otherwise
-- players enter an event whose advertised prizes have no money behind them.
-- An unfunded tournament isn't listed at all (it waits in 'pending_funding'),
-- so this is the backstop for the one case left: a listed tournament whose
-- prizes were raised before anyone paid, which reopens the gap until the
-- top-up is paid. Checked by the checkout route and by start_checkout.
CREATE OR REPLACE FUNCTION prize_pool_blocks_registration(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT NOT p.fully_funded FROM prize_pool_position(p_tournament_id) p), false);
$$;

-- Each funder's share of a prizes document: what the prizes naming them add up
-- to. A funder is matched on its name, ignoring case and surrounding spaces, so
-- "ACME Sdn Bhd" on one category and "acme sdn bhd " on another are one sponsor
-- with one payment link. funder_name is the spelling of its first appearance.
-- Prizes with no money, or no named funder (publish validation refuses those
-- when money is attached), are left out.
CREATE OR REPLACE FUNCTION declared_prize_funders(p_prizes jsonb)
RETURNS TABLE (funder_key text, funder_name text, amount_cents integer)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH items AS (
    SELECT btrim(c->'funding'->>'funder_name') AS name,
           (e->>'amount_cents')::numeric        AS amount,
           ci * 100000 + ei                     AS ord
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_prizes->'categories') = 'array'
                THEN p_prizes->'categories' ELSE '[]'::jsonb END) WITH ORDINALITY AS cc(c, ci),
         jsonb_array_elements(
           CASE WHEN jsonb_typeof(c->'entries') = 'array'
                THEN c->'entries' ELSE '[]'::jsonb END) WITH ORDINALITY AS ee(e, ei)
    WHERE jsonb_typeof(e->'amount_cents') = 'number'
    UNION ALL
    SELECT btrim(s->'funding'->>'funder_name'),
           (s->>'amount_cents')::numeric,
           1000000000 + si
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p_prizes->'special') = 'array'
                THEN p_prizes->'special' ELSE '[]'::jsonb END) WITH ORDINALITY AS ss(s, si)
    WHERE jsonb_typeof(s->'amount_cents') = 'number'
  )
  SELECT lower(name), (array_agg(name ORDER BY ord))[1], SUM(amount)::integer
  FROM items
  WHERE COALESCE(name, '') <> ''
  GROUP BY lower(name)
  HAVING SUM(amount) > 0;
$$;

-- =============================================
-- SET PRIZE FUNDER CONTACTS
-- Replaces a tournament's funder contacts with p_contacts, an array of
-- {funder_name, funder_email}: names not in it are removed, the rest are
-- upserted. Names match case- and space-insensitively, as in
-- declared_prize_funders. Emails are stored trimmed and lower-cased. Raises
-- PRIZE_FUNDER_CONTACT_INVALID on a blank name, a malformed address or the
-- same funder twice. Takes the tournament lock, so it can't interleave with
-- reconcile_prize_funding_requests reading the contacts.
-- =============================================


CREATE OR REPLACE FUNCTION set_prize_funder_contacts(p_tournament_id uuid, p_contacts jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_contacts jsonb := COALESCE(p_contacts, '[]'::jsonb);
  v_count    integer;
BEGIN
  PERFORM 1 FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(v_contacts) <> 'array' THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: not a list' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_contacts) x
    WHERE COALESCE(btrim(x->>'funder_name'), '') = ''
       OR length(btrim(x->>'funder_name')) > 255
  ) THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: funder name required' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_contacts) x
    WHERE x->>'funder_email' IS NULL
       OR length(btrim(x->>'funder_email')) > 255
       OR btrim(x->>'funder_email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ) THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: invalid email' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_contacts) x
    GROUP BY lower(btrim(x->>'funder_name')) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: duplicate funder' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM prize_funder_contacts c
  WHERE c.tournament_id = p_tournament_id
    AND c.funder_key NOT IN (
      SELECT lower(btrim(x->>'funder_name')) FROM jsonb_array_elements(v_contacts) x
    );

  INSERT INTO prize_funder_contacts (tournament_id, funder_name, funder_email)
  SELECT p_tournament_id, btrim(x->>'funder_name'), lower(btrim(x->>'funder_email'))
  FROM jsonb_array_elements(v_contacts) x
  ON CONFLICT (tournament_id, funder_key)
  DO UPDATE SET funder_name  = EXCLUDED.funder_name,
                funder_email = EXCLUDED.funder_email
  WHERE prize_funder_contacts.funder_name  IS DISTINCT FROM EXCLUDED.funder_name
     OR prize_funder_contacts.funder_email IS DISTINCT FROM EXCLUDED.funder_email;

  v_count := jsonb_array_length(v_contacts);
  RETURN v_count;
END;
$function$;

-- =============================================
-- RELEASE FUNDED TOURNAMENT
-- Lists a 'pending_funding' tournament (status → 'published') once its prize
-- pool is fully funded, or once it no longer needs funding at all (the
-- organizer switched to paying the winners themselves, or dropped the prize
-- money). Returns whether this call listed it. Takes the tournament lock;
-- callers that already hold it (settle_prize_funding,
-- reconcile_prize_funding_requests) simply re-take it.
--
-- published_at was stamped when the organizer published, and stays: that is
-- when they committed to the event, and chk_published_at (before the deadline
-- and the start) held then.
-- =============================================


CREATE OR REPLACE FUNCTION release_funded_tournament(p_tournament_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status tournament_status;
BEGIN
  SELECT status INTO v_status FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR v_status <> 'pending_funding' THEN
    RETURN false;
  END IF;
  IF now() >= tournament_start_instant(p_tournament_id) THEN
    RETURN false;
  END IF;
  IF NOT COALESCE((SELECT p.fully_funded FROM prize_pool_position(p_tournament_id) p), false) THEN
    RETURN false;
  END IF;

  UPDATE tournaments SET status = 'published' WHERE id = p_tournament_id;
  RETURN true;
END;
$$;

-- =============================================
-- RECONCILE PRIZE FUNDING REQUESTS
-- Makes a tournament's open funding requests match what its prizes ask of each
-- funder. Run when the tournament is published, whenever its prizes or funder
-- contacts change, when it is cancelled, and by the daily run. For each funder
-- (declared_prize_funders, plus any funder asked before):
--
--   need = the funder's declared share - what they have already paid
--
--   need <= 0                 every open request is cancelled
--   an open request asks for exactly `need` at the current address
--                             it is kept, and every other one is cancelled
--   otherwise                 every open request is cancelled and a new one
--                             asks for `need` (no address yet: reported in
--                             missing_contacts and nothing is created)
--
-- "Open" is pending and not cancelled. A failed request (the funder's payment
-- failed) is closed, so the next run asks again with a fresh link. When the
-- tournament isn't asking for money (not platform-distributed, a draft,
-- cancelled), every open request is cancelled.
--
-- Rows only: creating each new request's CHIP purchase, cancelling each
-- cancelled one's, and emailing the funder happen in the app afterwards
-- (src/services/prizes/funding-requests.ts), outside this transaction. Ends by
-- releasing the tournament if the pool is now funded.
--
-- Returns { created: [id], cancelled: [{id, chip_transaction_id}],
--           missing_contacts: [funder_name], released: bool }.
-- =============================================


CREATE OR REPLACE FUNCTION public.reconcile_prize_funding_requests(p_tournament_id uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tournament tournaments;
  v_asking     boolean;
  r            record;
  v_need       integer;
  v_keep       uuid;
  v_new_id     uuid;
  v_created    jsonb := '[]'::jsonb;
  v_cancelled  jsonb := '[]'::jsonb;
  v_missing    jsonb := '[]'::jsonb;
  v_batch      jsonb;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  v_asking := COALESCE(v_tournament.prizes->>'distribution', 'organizer') = 'platform'
              AND v_tournament.status IN ('pending_funding', 'published');

  FOR r IN
    WITH declared AS (
      SELECT d.* FROM declared_prize_funders(v_tournament.prizes) d WHERE v_asking
    ),
    asked AS (
      SELECT DISTINCT lower(btrim(f.funder_name)) AS funder_key
      FROM prize_fundings f WHERE f.tournament_id = p_tournament_id
    ),
    keys AS (
      SELECT declared.funder_key FROM declared UNION SELECT asked.funder_key FROM asked
    )
    SELECT k.funder_key,
           d.funder_name,
           COALESCE(d.amount_cents, 0) AS target_cents,
           c.funder_email,
           COALESCE((
             SELECT SUM(f.amount_cents) FROM prize_fundings f
             WHERE f.tournament_id = p_tournament_id
               AND lower(btrim(f.funder_name)) = k.funder_key
               AND f.status = 'paid'
           ), 0)::integer AS paid_cents
    FROM keys k
    LEFT JOIN declared d ON d.funder_key = k.funder_key
    LEFT JOIN prize_funder_contacts c
      ON c.tournament_id = p_tournament_id
     AND lower(btrim(c.funder_name)) = k.funder_key
    ORDER BY k.funder_key
  LOOP
    v_need := r.target_cents - r.paid_cents;
    v_keep := NULL;

    IF v_need > 0 AND r.funder_email IS NOT NULL THEN
      SELECT f.id INTO v_keep
      FROM prize_fundings f
      WHERE f.tournament_id = p_tournament_id
        AND lower(btrim(f.funder_name)) = r.funder_key
        AND f.status = 'pending' AND f.cancelled_at IS NULL
        AND f.amount_cents = v_need
        AND lower(f.funder_email) = lower(r.funder_email)
      ORDER BY f.created_at DESC
      LIMIT 1;
    END IF;

    WITH c AS (
      UPDATE prize_fundings f
        SET cancelled_at = now()
      WHERE f.tournament_id = p_tournament_id
        AND lower(btrim(f.funder_name)) = r.funder_key
        AND f.status = 'pending' AND f.cancelled_at IS NULL
        AND f.id IS DISTINCT FROM v_keep
      RETURNING f.id, f.chip_purchase_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'chip_purchase_id', c.chip_purchase_id)), '[]'::jsonb)
      INTO v_batch FROM c;
    v_cancelled := v_cancelled || v_batch;

    IF v_need > 0 AND v_keep IS NULL THEN
      IF r.funder_email IS NULL THEN
        v_missing := v_missing || to_jsonb(r.funder_name);
      ELSE
        INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, created_by)
        VALUES (p_tournament_id, r.funder_name, lower(r.funder_email), v_need, p_actor)
        RETURNING id INTO v_new_id;
        v_created := v_created || to_jsonb(v_new_id);
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'created',          v_created,
    'cancelled',        v_cancelled,
    'missing_contacts', v_missing,
    'released',         release_funded_tournament(p_tournament_id)
  );
END;
$function$;

-- =============================================
-- SETTLE PRIZE FUNDING (idempotent, keyed by a prize_fundings row)
-- Called by the CHIP Collect webhook when a prize-funding purchase reports an
-- outcome. The settle_checkout_attempt shape:
--   paid  → book ONE type='prize_funding' ledger row (which feeds
--           prize_pool_balance_cents) and mark the contribution paid. "Real money
--           wins": honored over a row already marked failed. Only honored when
--           p_amount_cents matches what the funder was asked for; a mismatch is
--           left as-is and reported back for manual reconciliation.
--   !paid → only a still-pending row becomes failed; a paid one is never undone.
--   already paid → no-op, reported back.
-- A payment that completes the pool of a 'pending_funding' tournament lists it
-- (release_funded_tournament), reported back as went_live so the caller can
-- refresh the public pages and tell the organizer.
--
-- The ledger row carries the ORGANIZING org, like every payments row, so it
-- groups with the tournament's other money in the summary view; it moves
-- net_payout_cents by nothing because the view never reads prize types there.
-- =============================================


CREATE OR REPLACE FUNCTION public.settle_prize_funding(p_funding_id uuid, p_paid boolean, p_amount_cents integer DEFAULT NULL::integer, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_funding         prize_fundings;
  v_tournament_id   uuid;
  v_org_id          uuid;
  v_payment_id      uuid;
  v_amount_mismatch boolean := false;
  v_newly_paid      boolean := false;
  v_went_live       boolean := false;
BEGIN
  -- Tournament lock first, then the row, as everywhere else:
  -- reconcile_prize_funding_requests locks in that order, and this may release
  -- the tournament.
  SELECT tournament_id INTO v_tournament_id FROM prize_fundings WHERE id = p_funding_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize funding % not found', p_funding_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM tournaments WHERE id = v_tournament_id FOR UPDATE;

  SELECT * INTO v_funding FROM prize_fundings WHERE id = p_funding_id FOR UPDATE;

  IF p_paid THEN
    IF v_funding.status <> 'paid' THEN
      IF p_amount_cents IS NOT NULL AND p_amount_cents <> v_funding.amount_cents THEN
        v_amount_mismatch := true;
      ELSE
        SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_funding.tournament_id;

        INSERT INTO payments (
          type, tournament_id, user_id, organization_id,
          gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
          payment_method, status, paid_at
        ) VALUES (
          'prize_funding', v_funding.tournament_id, NULL, v_org_id,
          v_funding.amount_cents, 0, v_funding.amount_cents, 'MYR',
          p_payment_method, 'paid', now()
        )
        RETURNING id INTO v_payment_id;

        UPDATE prize_fundings
          SET status         = 'paid',
              payment_id     = v_payment_id,
              paid_at        = now(),
              payment_method = COALESCE(p_payment_method, payment_method)
          WHERE id = p_funding_id;

        v_newly_paid := true;
        -- The payment that completes the pool lists the tournament.
        v_went_live := release_funded_tournament(v_funding.tournament_id);
      END IF;
    END IF;
  ELSIF v_funding.status = 'pending' THEN
    UPDATE prize_fundings SET status = 'failed' WHERE id = p_funding_id;
  END IF;

  RETURN jsonb_build_object(
    'funding_id',        p_funding_id,
    'tournament_id',     v_funding.tournament_id,
    'already_processed', v_funding.status = 'paid',
    'amount_mismatch',   v_amount_mismatch,
    'newly_paid',        v_newly_paid,
    'went_live',         v_went_live
  );
END;
$function$;

-- =============================================
-- PRIZE PAYEES
-- =============================================
-- Whose account each winner's prize is paid to (#718), for many winners at
-- once, so the award lists and emails read the same rule as
-- claim_prize_award_send. A winner with an active 'minor' guardianship is paid
-- to a guardian: the one whose active account is verified, else one who has an
-- account at all, else the earliest guardianship, then the guardian's id, so
-- the same guardian is chosen every time. Everyone else is paid to their own
-- account.
CREATE OR REPLACE FUNCTION prize_payees(p_winners uuid[])
RETURNS TABLE (
  winner_player_id uuid,
  payee_player_id  uuid,
  reason           prize_payee_reason
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT w.id,
         COALESCE(g.guardian_player_id, w.id),
         CASE WHEN g.guardian_player_id IS NULL THEN 'winner'
              ELSE 'guardian_of_minor' END::prize_payee_reason
    FROM unnest(p_winners) AS w(id)
    LEFT JOIN LATERAL (
      SELECT gp.id AS guardian_player_id
        FROM guardianships gs
        JOIN users gu ON gu.id = gs.guardian_user_id AND gu.deleted_at IS NULL
        JOIN player_profiles gp ON gp.user_id = gs.guardian_user_id
        LEFT JOIN player_bank_accounts b
          ON b.player_id = gp.id AND b.is_active
       WHERE gs.dependent_player_id = w.id
         AND gs.status = 'active'
         AND gs.basis = 'minor'
       ORDER BY (b.status = 'verified') DESC NULLS LAST,
                (b.id IS NOT NULL) DESC,
                gs.created_at,
                gs.guardian_user_id
       LIMIT 1
    ) g ON true
   WHERE w.id IS NOT NULL;
$$;

-- =============================================
-- ENTER PRIZE AWARD
-- The organizer names a winner, after the event. Nothing is reserved and
-- nothing moves until a platform admin approves it (review_prize_award). Refused
-- with PRIZE_AWARD_NOT_ALLOWED: <code> when:
--   not_platform_distributed  the organizer pays this tournament's winners
--   tournament_not_published / tournament_cancelled / cancellation_pending
--   tournament_not_finished   before the last day of play, in the venue's zone
--   winner_not_registered     the winner holds no confirmed registration: a
--                             prize can only go to someone who played
--   prize_not_declared        no such category + place (or special prize)
-- and PRIZE_AWARD_EXCEEDS_PRIZE when the live awards for that prize would add
-- up to more than it declares. Several awards for one prize are allowed (a tie
-- split between players) as long as they fit inside it.
--
-- Takes the tournament lock, so two entries for one prize can't both fit.
-- =============================================
CREATE OR REPLACE FUNCTION enter_prize_award(
  p_tournament_id uuid,
  p_player_id     uuid,
  p_category      text,
  p_place         text,
  p_amount_cents  integer,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_declared   integer;
  v_committed  integer;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'amount_cents must be positive' USING ERRCODE = '22023';
  END IF;
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_entered_by, v_tournament.organization_id, 'payout.request');

  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') <> 'platform' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;
  -- The final round is played on end_date, so results exist from that day on.
  IF (v_tournament.end_date::timestamp AT TIME ZONE v_tournament.timezone) > now() THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF now() >= prize_claim_deadline(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
  END IF;
  IF p_player_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.player_id = p_player_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  v_declared := declared_prize_amount_cents(v_tournament.prizes, v_category, v_place);
  IF v_declared IS NULL OR v_declared <= 0 THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.amount_cents), 0) INTO v_committed
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
      AND a.category = v_category
      AND a.place IS NOT DISTINCT FROM v_place
      AND a.approval <> 'rejected'
      AND a.status <> 'failed';

  IF v_committed + p_amount_cents > v_declared THEN
    RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_PRIZE: % cents requested, % cents of this prize is left',
      p_amount_cents, v_declared - v_committed
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO prize_awards (
    tournament_id, organization_id, player_id, category, place, amount_cents, entered_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, p_player_id, v_category, v_place,
    p_amount_cents, p_entered_by
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- =============================================
-- REVIEW PRIZE AWARD
-- A platform admin approves or rejects an entered award. The review_payout_request
-- shape: tournament lock, then the award; P0002 when missing; P0001
-- PRIZE_AWARD_ALREADY_REVIEWED once reviewed.
--
-- Approve is where the hard guard lives. Under the tournament lock it refuses
-- unless the pool is FULLY funded (PRIZE_AWARD_NOT_ALLOWED: pool_not_funded) and
-- the award fits in what is still uncommitted:
--
--   amount <= available_prize_pool_cents(tournament, this award)
--
-- else PRIZE_AWARD_EXCEEDS_POOL. Because every approval takes the same row lock
-- and reads the reservations committed before it, concurrent approvals can never
-- together exceed the collected pool. It also refuses on a cancelled or
-- cancelling tournament, or an award whose winner's account has been deleted.
--
-- Approve does NOT move money: the route calls executePrizeAward afterwards.
-- Reject records the reason and frees nothing (nothing was reserved).
-- =============================================
CREATE OR REPLACE FUNCTION review_prize_award(
  p_award_id         uuid,
  p_reviewer_id      uuid,
  p_action           text,
  p_rejection_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_tournament    tournaments;
  v_award         prize_awards;
  v_position      record;
  v_available     integer;
  v_new_approval  approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_WITHDRAWN: the organizer withdrew prize award %', p_award_id
      USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_ALREADY_REVIEWED: prize award % already reviewed', p_award_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    IF v_tournament.status = 'cancelled' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
    ) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
    END IF;
    IF now() >= prize_claim_deadline(v_tournament_id) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
    END IF;
    IF v_award.player_id IS NULL THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_missing' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_position FROM prize_pool_position(v_tournament_id);
    IF v_position.distribution <> 'platform' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_position.fully_funded THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: pool_not_funded' USING ERRCODE = 'P0001';
    END IF;

    v_available := available_prize_pool_cents(v_tournament_id, p_award_id);
    IF v_award.amount_cents > v_available THEN
      RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_POOL: % cents requested, % cents of the collected pool is uncommitted',
        v_award.amount_cents, v_available
        USING ERRCODE = 'P0001';
    END IF;

    v_new_approval := 'approved';
    UPDATE prize_awards
      SET approval    = v_new_approval,
          reviewed_by = p_reviewer_id,
          reviewed_at = v_reviewed_at
      WHERE id = p_award_id;
  ELSE
    v_new_approval := 'rejected';
    UPDATE prize_awards
      SET approval         = v_new_approval,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'player_id',       v_award.player_id,
    'amount_cents',    v_award.amount_cents,
    'approval',        v_new_approval,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

-- =============================================
-- WITHDRAW PRIZE AWARD
-- =============================================
-- The organizer withdraws an award while it awaits review (#611): approval
-- 'rejected' with withdrawn_at / withdrawn_by, and no admin review. Takes the
-- tournament lock, then the award, the same order as enter_prize_award and
-- review_prize_award, so a withdrawal and an approval serialise. Once approved
-- its money is reserved and the send may be under way, so reversing it stays
-- an admin decision.
--
-- Refuses with:
--   P0002                                    no such award in that tournament
--   PRIZE_AWARD_NOT_WITHDRAWABLE: approved   (P0001) an admin approved it
--   PRIZE_AWARD_NOT_WITHDRAWABLE: rejected   (P0001) an admin rejected it
--   PRIZE_AWARD_NOT_WITHDRAWABLE: withdrawn  (P0001) already withdrawn
CREATE OR REPLACE FUNCTION withdraw_prize_award(
  p_tournament_id uuid,
  p_award_id      uuid,
  p_withdrawn_by  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org          uuid;
  v_award        prize_awards;
  v_withdrawn_at timestamptz := now();
BEGIN
  SELECT organization_id INTO v_org FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_withdrawn_by, v_org, 'payout.request');

  SELECT * INTO v_award FROM prize_awards
    WHERE id = p_award_id AND tournament_id = p_tournament_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_WITHDRAWABLE: withdrawn' USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_WITHDRAWABLE: %', v_award.approval USING ERRCODE = 'P0001';
  END IF;

  UPDATE prize_awards
    SET approval     = 'rejected',
        withdrawn_by = p_withdrawn_by,
        withdrawn_at = v_withdrawn_at
    WHERE id = p_award_id;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'player_id',       v_award.player_id,
    'category',        v_award.category,
    'place',           v_award.place,
    'amount_cents',    v_award.amount_cents,
    'withdrawn_at',    v_withdrawn_at
  );
END;
$$;

-- =============================================
-- CLAIM PRIZE AWARD SEND
-- claim_payout_send for an award. executePrizeAward calls it immediately before
-- asking CHIP for the transfer. Under the tournament lock it re-checks that the
-- tournament isn't cancelled or cancelling and that the award still fits in the
-- pool, snapshots the payee's active VERIFIED bank account (prize_payees: the
-- winner's own, or a minor winner's guardian's, #718) with payee_player_id /
-- payee_reason, and moves the row from 'pending' to 'processing'.
--
-- Returns NULL once claimed, else why not: 'not_claimable' (missing, unapproved,
-- settled or already claimed), 'tournament_cancelled', 'cancellation_pending',
-- 'winner_missing', 'bank_account_not_verified' (the winner has no verified
-- account yet: the award waits, with its money reserved), or 'pool_insufficient'.
-- =============================================
CREATE OR REPLACE FUNCTION claim_prize_award_send(p_award_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_status        tournament_status;
  v_award         prize_awards;
  v_payee         record;
  v_bank_id       uuid;
BEGIN
  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RETURN 'not_claimable';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.processed_at IS NOT NULL
     OR v_award.approval <> 'approved'
     OR v_award.status <> 'pending' THEN
    RETURN 'not_claimable';
  END IF;

  IF v_status = 'cancelled' THEN
    RETURN 'tournament_cancelled';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
  ) THEN
    RETURN 'cancellation_pending';
  END IF;
  IF now() >= prize_claim_deadline(v_tournament_id) THEN
    RETURN 'claim_deadline_passed';
  END IF;
  IF v_award.player_id IS NULL THEN
    RETURN 'winner_missing';
  END IF;

  IF v_award.amount_cents > available_prize_pool_cents(v_tournament_id, p_award_id) THEN
    RETURN 'pool_insufficient';
  END IF;

  SELECT * INTO v_payee FROM prize_payees(ARRAY[v_award.player_id]);

  SELECT b.id INTO v_bank_id
    FROM player_bank_accounts b
    WHERE b.player_id = v_payee.payee_player_id
      AND b.is_active
      AND b.status = 'verified'
      AND b.chip_bank_account_id IS NOT NULL;
  IF v_bank_id IS NULL THEN
    RETURN 'bank_account_not_verified';
  END IF;

  UPDATE prize_awards
    SET status          = 'processing',
        bank_account_id = v_bank_id,
        payee_player_id = v_payee.payee_player_id,
        payee_reason    = v_payee.reason
    WHERE id = p_award_id;
  RETURN NULL;
END;
$$;

-- =============================================
-- SETTLE PRIZE AWARD (idempotent, keyed by a prize_awards row)
-- settle_payout for an award, reached from the synchronous send response or the
-- CHIP Send webhook, whichever comes first:
--   paid  → book ONE type='player_prize' ledger row (user_id = the payee's
--           account, organization_id = the organizing org) and stamp the award paid. The
--           ledger row drains prize_pool_balance_cents and nothing else.
--   !paid → record why, status 'failed', processed. No ledger row. Terminal, as
--           for payouts: CHIP dedupes on `reference`, so the winner is entered
--           again as a new award.
--   already processed → no-op, reported back.
--
-- "Real money wins": more settled than the pool had available is booked anyway and
-- reported as over_award, to be logged at error level.
--
-- A late 'paid' on a 'failed' award is booked too (#1004), unless the winner's
-- re-entered award for the same tournament, payee, category and place is
-- already being sent or has been paid: two live awards can't both be booked
-- (uniq_live_prize_award), so it is reported (booked = false) for the admins
-- to reconcile. A retry not yet sent is rejected or failed, as for payouts. A
-- forfeited award was never sent and is never booked.
-- =============================================


CREATE OR REPLACE FUNCTION public.settle_prize_award(p_award_id uuid, p_chip_send_instruction_id bigint, p_paid boolean, p_amount_cents integer DEFAULT NULL::integer, p_receipt_url text DEFAULT NULL::text, p_failure_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_award       prize_awards;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_award  boolean := false;
  v_late        boolean := false;
  v_retry       prize_awards;
  v_retry_was   payout_status;
BEGIN
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.processed_at IS NOT NULL THEN
    IF NOT (p_paid AND v_award.status = 'failed') THEN
      RETURN jsonb_build_object(
        'award_id',          v_award.id,
        'tournament_id',     v_award.tournament_id,
        'already_processed', true,
        'settled',           true,
        'paid',              v_award.status = 'paid',
        'paid_after_failed', false
      );
    END IF;

    -- CHIP sent it after all. The winner may have been entered again since;
    -- that award is this one's retry.
    SELECT * INTO v_retry
    FROM prize_awards
    WHERE tournament_id = v_award.tournament_id
      AND category = v_award.category
      AND COALESCE(place, '') = COALESCE(v_award.place, '')
      AND player_id IS NOT DISTINCT FROM v_award.player_id
      AND id <> v_award.id
      AND approval <> 'rejected'
      AND status <> 'failed'
    FOR UPDATE;
    v_retry_was := v_retry.status;

    -- A forfeited award was never sent, and a retry already sent or paid
    -- holds the live slot: neither can be booked here.
    IF v_award.forfeited_at IS NOT NULL OR v_retry.status IN ('processing', 'paid') THEN
      RETURN jsonb_build_object(
        'award_id',          v_award.id,
        'tournament_id',     v_award.tournament_id,
        'already_processed', true,
        'settled',           true,
        'paid',              false,
        'paid_after_failed', true,
        'booked',            false,
        'retry_award_id',    v_retry.id,
        'retry_status',      v_retry_was
      );
    END IF;

    v_late := true;
    IF v_retry.id IS NOT NULL AND v_retry.approval = 'pending' THEN
      UPDATE prize_awards
        SET approval         = 'rejected',
            reviewed_at      = now(),
            rejection_reason = 'The earlier transfer for this prize went through after all.'
        WHERE id = v_retry.id;
    ELSIF v_retry.id IS NOT NULL THEN
      UPDATE prize_awards
        SET status         = 'failed',
            failure_reason = 'superseded_by_late_paid',
            processed_at   = now()
        WHERE id = v_retry.id;
    END IF;
  END IF;

  v_instruction := COALESCE(p_chip_send_instruction_id, v_award.chip_send_instruction_id);

  IF p_paid THEN
    IF v_instruction IS NULL THEN
      RAISE EXCEPTION 'prize award % settled as paid with no send instruction id', p_award_id
        USING ERRCODE = 'P0001';
    END IF;

    v_settled := COALESCE(p_amount_cents, v_award.amount_cents);
    IF v_settled <= 0 THEN
      RAISE EXCEPTION 'prize award % settled with a non-positive amount (%)', p_award_id, v_settled
        USING ERRCODE = 'P0001';
    END IF;

    v_over_award := v_settled > available_prize_pool_cents(v_award.tournament_id, p_award_id);

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, status, paid_at
    ) VALUES (
      'player_prize', v_award.tournament_id,
      (SELECT user_id FROM player_profiles WHERE id = v_award.payee_player_id),
      v_award.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE prize_awards
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
          chip_send_instruction_id = v_instruction,
          chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
          failure_reason           = NULL,
          processed_at             = now()
      WHERE id = p_award_id;
  ELSE
    UPDATE prize_awards
      SET status                   = 'failed',
          chip_send_instruction_id = v_instruction,
          failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
          processed_at             = now()
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'award_id',          v_award.id,
    'tournament_id',     v_award.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_award',        v_over_award,
    'paid_after_failed', v_late,
    'booked',            p_paid,
    'retry_award_id',    v_retry.id,
    'retry_status',      v_retry_was
  );
END;
$function$;

-- =============================================
-- COMMISSION SCHEDULE (#856)
-- The rate history lives in commission_rates (001). Platform admins schedule
-- and cancel changes through the two functions below, which check
-- platform.manage themselves so no API path can get around it.
-- =============================================
-- =============================================
-- COMMISSION RATE AT A MOMENT
-- A cancelled change never took effect (cancel_commission_change refuses one
-- that has), so it is skipped at every moment.
-- =============================================
CREATE FUNCTION commission_rate_at(p_at timestamptz)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT rate
  FROM commission_rates
  WHERE cancelled_at IS NULL
    AND effective_at <= p_at
  ORDER BY effective_at DESC, created_at DESC
  LIMIT 1;
$$;

-- =============================================
-- SCHEDULE A COMMISSION CHANGE
-- Errors (all but the first are P0001):
--   COMMISSION_FORBIDDEN (42501)         p_admin_id lacks platform.manage
--   INVALID_COMMISSION_RATE (22023)      not 0-100 with at most 2 decimals
--   COMMISSION_CHANGE_PENDING            another change hasn't taken effect
--   COMMISSION_RATE_UNCHANGED            the rate in effect now
--   COMMISSION_INCREASE_TOO_SOON         an increase under 28 days out
-- The table lock makes concurrent calls take turns, so two can't both find
-- nothing pending.
-- =============================================


CREATE OR REPLACE FUNCTION public.schedule_commission_change(p_rate numeric, p_effective_at timestamp with time zone, p_admin_id uuid)
 RETURNS commission_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_pending   commission_rates;
  v_current   numeric;
  v_effective timestamptz;
  v_row       commission_rates;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage', 'COMMISSION_FORBIDDEN');
  IF p_rate IS NULL OR p_rate < 0 OR p_rate > 100 OR p_rate <> round(p_rate, 2) THEN
    RAISE EXCEPTION 'INVALID_COMMISSION_RATE: the rate must be between 0 and 100 with at most 2 decimal places, got %', p_rate
      USING ERRCODE = '22023';
  END IF;
  LOCK TABLE commission_rates IN SHARE ROW EXCLUSIVE MODE;
  SELECT * INTO v_pending
  FROM commission_rates
  WHERE cancelled_at IS NULL
    AND effective_at > now()
  ORDER BY effective_at
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_PENDING: a change to % takes effect at %; cancel it first',
      v_pending.rate, v_pending.effective_at
      USING ERRCODE = 'P0001';
  END IF;
  v_effective := GREATEST(COALESCE(p_effective_at, now()), now());
  v_current   := commission_rate_at(now());
  IF p_rate = v_current THEN
    RAISE EXCEPTION 'COMMISSION_RATE_UNCHANGED: the commission is already %', v_current
      USING ERRCODE = 'P0001';
  END IF;
  IF p_rate > v_current AND v_effective < now() + interval '28 days' THEN
    RAISE EXCEPTION 'COMMISSION_INCREASE_TOO_SOON: an increase from % to % can take effect no earlier than %',
      v_current, p_rate, now() + interval '28 days'
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO commission_rates (rate, effective_at, created_by)
  VALUES (p_rate, v_effective, p_admin_id)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;

-- =============================================
-- CANCEL A COMMISSION CHANGE
-- Errors:
--   COMMISSION_FORBIDDEN (42501)              p_admin_id lacks platform.manage
--   (P0002)                                   no such change
--   COMMISSION_CHANGE_ALREADY_CANCELLED       (P0001)
--   COMMISSION_CHANGE_IN_EFFECT               (P0001) it has taken effect;
--                                             schedule a new change instead
-- =============================================


CREATE OR REPLACE FUNCTION public.cancel_commission_change(p_change_id uuid, p_admin_id uuid)
 RETURNS commission_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row commission_rates;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage', 'COMMISSION_FORBIDDEN');
  SELECT * INTO v_row FROM commission_rates WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission change % not found', p_change_id USING ERRCODE = 'P0002';
  END IF;
  IF v_row.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_ALREADY_CANCELLED: the change to % was cancelled at %',
      v_row.rate, v_row.cancelled_at
      USING ERRCODE = 'P0001';
  END IF;
  IF v_row.effective_at <= now() THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_IN_EFFECT: the change to % took effect at %; schedule a new change instead',
      v_row.rate, v_row.effective_at
      USING ERRCODE = 'P0001';
  END IF;
  UPDATE commission_rates
  SET cancelled_at = now(),
      cancelled_by = p_admin_id
  WHERE id = p_change_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;

-- A rate is "fixed" once it is set, rather than whenever the status isn't
-- draft, so a tournament that somehow went back to draft would keep its rate
-- and not pick up a new one on the next publish. Inside the function only:
-- a SECURITY DEFINER trigger can read commission_rates for an org member
-- writing through RLS.
CREATE FUNCTION fix_tournament_commission_rate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.commission_rate IS NOT NULL THEN
    IF NEW.commission_rate IS DISTINCT FROM OLD.commission_rate THEN
      RAISE EXCEPTION 'COMMISSION_RATE_FIXED: tournament % was published at a commission of %, which cannot change',
        NEW.id, OLD.commission_rate
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'draft' THEN
    NEW.commission_rate := NULL;
    RETURN NEW;
  END IF;

  NEW.commission_rate := commission_rate_at(now());
  IF NEW.commission_rate IS NULL THEN
    RAISE EXCEPTION 'NO_COMMISSION_RATE: no commission rate is in effect, so tournament % cannot be published', NEW.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fix_commission_rate BEFORE INSERT OR UPDATE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION fix_tournament_commission_rate();


-- =============================================
-- PRIZE CLAIM DEADLINE (#668, #610)
-- Organizer Agreement section 9 and Terms section 5: a prize MY Chess Tour
-- distributes, still unclaimed at the deadline, is forfeited and returned to
-- the parties who funded it. A winner can claim through the same calendar date
-- three months after the last day of play (end_date), in the venue's
-- timezone; the deadline is the midnight after it. A tournament ending on 10
-- March can be claimed for until the end of 10 June; one ending on 30 November
-- until the end of the last day of February.
--
-- From the deadline: enter_prize_award and review_prize_award (approve) refuse
-- with PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed; claim_prize_award_send
-- returns 'claim_deadline_passed', checked under the tournament lock, so
-- neither the daily retry, a late bank-details save nor an admin's retry can
-- pay an award after the cutoff (one already 'processing' finishes as usual);
-- and prize_pool_returnable releases every declared prize not being sent.
--
-- forfeit_expired_prize_awards(p_now) is the daily pass: every approved award
-- still 'pending' (never claimed) past its deadline moves to 'failed' with
-- forfeited_at, which releases its reservation for the manual pro-rata return
-- to funders. It takes the tournament lock, then the award, the order a claim
-- takes them. Returns what it forfeited, for the admin email. p_now exists for
-- the tests. An award still awaiting review at the deadline reserves nothing
-- and is left for an admin to reject.
-- =============================================
CREATE OR REPLACE FUNCTION prize_claim_deadline(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT ((t.end_date + interval '3 months')::date + 1)::timestamp AT TIME ZONE t.timezone
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;



CREATE OR REPLACE FUNCTION forfeit_expired_prize_awards(p_now timestamptz DEFAULT now())
RETURNS TABLE (
  award_id      uuid,
  tournament_id uuid,
  amount_cents  integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_candidate record;
  v_award     prize_awards;
BEGIN
  FOR v_candidate IN
    SELECT a.id, a.tournament_id
      FROM prize_awards a
      WHERE a.approval = 'approved'
        AND a.status = 'pending'
        AND a.processed_at IS NULL
        AND prize_claim_deadline(a.tournament_id) <= p_now
      ORDER BY a.tournament_id, a.id
  LOOP
    PERFORM 1 FROM tournaments t WHERE t.id = v_candidate.tournament_id FOR UPDATE;
    SELECT * INTO v_award FROM prize_awards a WHERE a.id = v_candidate.id FOR UPDATE;

    CONTINUE WHEN v_award.approval <> 'approved'
               OR v_award.status <> 'pending'
               OR v_award.processed_at IS NOT NULL;

    UPDATE prize_awards a
      SET status         = 'failed',
          forfeited_at   = now(),
          processed_at   = now(),
          failure_reason = 'forfeited: unclaimed three months after the tournament ended'
      WHERE a.id = v_award.id;

    award_id      := v_award.id;
    tournament_id := v_award.tournament_id;
    amount_cents  := v_award.amount_cents;
    RETURN NEXT;
  END LOOP;
END;
$$;


-- =============================================
-- PRIZE POOL RETURNS (#610)
-- Pool money goes back to its funders through prize_returns (001).
--
--   prize_pool_returnable(tournament)  how much may go back now, and why:
--     * cancelled: everything not already being sent to a winner (an approved
--       award 'processing'). An award still 'pending' is never sent:
--       claim_prize_award_send refuses a cancelled tournament.
--     * published, past prize_claim_deadline: the same. Awards still
--       'pending' are forfeited by the daily run.
--     * published, after the last day of play: what the declared prizes no
--       longer need. Every declared prize not yet paid stays held until the
--       claim deadline, as does any award beyond them, which leaves only money
--       paid in beyond the declared prizes.
--     * a tournament the platform doesn't distribute for (the organizer took
--       distribution back before anything was paid, and a cancelled link was
--       paid anyway): everything not being sent.
--     * otherwise (draft, pending_funding, before the last day of play, a
--       cancellation under review): nothing.
--     Already returned money and returns in flight are taken off first.
--
--   queue_prize_pool_return(tournament)  under the tournament lock, splits
--     what is returnable across the paid prize_fundings rows, pro rata to
--     what each paid in, never more than a purchase has left to refund, with
--     the rounding remainder going to the earliest payments. Safe to call any
--     time: an in-flight return is already taken off. Called by the
--     cancellation approval and the daily run. A CHIP Collect refund costs the
--     merchant nothing that is passed on, so no transfer cost is deducted.
--
--   list_prize_pool_return_candidates()  the daily run's work list.
--   list_unfired_prize_returns, claim_prize_return_fire, settle_prize_return
--     the twins of list_unfired_cancellation_refunds, claim_refund_fire and
--     settle_refund. The fire-due rule is refund_fire_due's.
--   record_manual_prize_return(return, admin, reference)  books a return an
--     admin made outside the app for a purchase CHIP will no longer refund.
--     Refused while a fire is in flight, so a webhook can't settle the same
--     return a second time.
--   list_prize_returns(p_min_age)  the admin page.
-- =============================================



CREATE OR REPLACE FUNCTION prize_pool_returnable(p_tournament_id uuid)
RETURNS TABLE (
  reason           prize_return_reason,
  returnable_cents integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t          tournaments;
  v_platform   boolean;
  v_funded     integer;
  v_paid_out   integer;
  v_returned   integer;
  v_in_flight  integer;
  v_sending    integer;
  v_reserved   integer;
  v_reviewing  integer;
  v_declared   integer;
  v_hold       integer;
BEGIN
  SELECT * INTO v_t FROM tournaments t WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_platform := COALESCE(v_t.prizes->>'distribution', 'organizer') = 'platform';
  v_declared := declared_prize_total_cents(v_t.prizes);

  SELECT COALESCE(SUM(s.total_prize_funding_cents), 0)::integer,
         COALESCE(SUM(s.total_prizes_cents), 0)::integer,
         COALESCE(SUM(s.total_prize_returned_cents), 0)::integer
    INTO v_funded, v_paid_out, v_returned
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id;

  v_in_flight := prize_returns_in_flight_cents(p_tournament_id);

  SELECT
    COALESCE(SUM(a.amount_cents) FILTER (
      WHERE a.approval = 'approved' AND a.status = 'processing'
    ), 0)::integer,
    COALESCE(SUM(a.amount_cents) FILTER (
      WHERE a.approval = 'approved' AND a.status IN ('pending', 'processing')
    ), 0)::integer,
    COALESCE(SUM(a.amount_cents) FILTER (WHERE a.approval = 'pending'), 0)::integer
    INTO v_sending, v_reserved, v_reviewing
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id;

  IF v_t.status = 'cancelled' THEN
    v_hold := v_sending;
  ELSIF v_t.status <> 'published'
     OR EXISTS (
       SELECT 1 FROM tournament_cancellation_requests c
       WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
     ) THEN
    v_hold := NULL;
  ELSIF NOT v_platform OR now() >= prize_claim_deadline(p_tournament_id) THEN
    v_hold := v_sending;
  ELSIF now() >= tournament_end_instant(p_tournament_id) THEN
    v_hold := GREATEST(v_declared - v_paid_out, v_reserved + v_reviewing);
  ELSE
    v_hold := NULL;
  END IF;

  reason := CASE WHEN v_t.status = 'cancelled'
                 THEN 'tournament_cancelled'::prize_return_reason
                 ELSE 'not_awarded'::prize_return_reason END;
  returnable_cents := CASE
    WHEN v_hold IS NULL THEN 0
    ELSE GREATEST(0, v_funded - v_paid_out - v_returned - v_in_flight - v_hold)
  END;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION queue_prize_pool_return(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pos       record;
  v_ids       uuid[];
  v_weight    bigint[];
  v_cap       integer[];
  v_take      integer[];
  v_remaining integer;
  v_round     integer;
  v_open_w    bigint;
  v_step      integer;
  v_given     integer;
  v_n         integer;
  i           integer;
  v_return_id uuid;
  v_queued    jsonb := '[]'::jsonb;
BEGIN
  PERFORM 1 FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_pos FROM prize_pool_returnable(p_tournament_id);
  v_remaining := COALESCE(v_pos.returnable_cents, 0);

  IF v_remaining > 0 THEN
    SELECT array_agg(f.id ORDER BY f.paid_at, f.id),
           array_agg(f.amount_cents::bigint ORDER BY f.paid_at, f.id),
           array_agg(
             (f.amount_cents - COALESCE((
               SELECT SUM(r.amount_cents) FROM prize_returns r WHERE r.prize_funding_id = f.id
             ), 0) - prize_funding_charged_back_cents(f.id))::integer
             ORDER BY f.paid_at, f.id)
      INTO v_ids, v_weight, v_cap
      FROM prize_fundings f
      WHERE f.tournament_id = p_tournament_id
        AND f.status = 'paid';

    v_n := COALESCE(array_length(v_ids, 1), 0);
    v_take := array_fill(0, ARRAY[GREATEST(v_n, 1)]);

    WHILE v_remaining > 0 LOOP
      v_open_w := 0;
      FOR i IN 1..v_n LOOP
        IF v_cap[i] - v_take[i] > 0 THEN
          v_open_w := v_open_w + v_weight[i];
        END IF;
      END LOOP;
      EXIT WHEN v_open_w = 0;

      v_round := v_remaining;
      v_given := 0;
      FOR i IN 1..v_n LOOP
        IF v_cap[i] - v_take[i] > 0 THEN
          v_step := LEAST(v_cap[i] - v_take[i], (v_round * v_weight[i] / v_open_w)::integer);
          v_take[i] := v_take[i] + v_step;
          v_given := v_given + v_step;
        END IF;
      END LOOP;
      v_remaining := v_remaining - v_given;

      IF v_given = 0 THEN
        FOR i IN 1..v_n LOOP
          EXIT WHEN v_remaining = 0;
          IF v_cap[i] - v_take[i] > 0 THEN
            v_take[i] := v_take[i] + 1;
            v_remaining := v_remaining - 1;
          END IF;
        END LOOP;
      END IF;
    END LOOP;

    FOR i IN 1..v_n LOOP
      CONTINUE WHEN v_take[i] = 0;
      INSERT INTO prize_returns (tournament_id, prize_funding_id, amount_cents, reason)
        VALUES (p_tournament_id, v_ids[i], v_take[i], v_pos.reason)
        RETURNING id INTO v_return_id;
      v_queued := v_queued || jsonb_build_object(
        'return_id', v_return_id,
        'prize_funding_id', v_ids[i],
        'amount_cents', v_take[i]
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'tournament_id', p_tournament_id,
    'reason', v_pos.reason,
    'queued', v_queued,
    'total_cents', COALESCE((
      SELECT SUM((q->>'amount_cents')::integer) FROM jsonb_array_elements(v_queued) q
    ), 0)
  );
END;
$$;



CREATE OR REPLACE FUNCTION list_prize_pool_return_candidates()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT f.tournament_id
  FROM prize_fundings f
  WHERE f.status = 'paid'
    AND (SELECT p.returnable_cents FROM prize_pool_returnable(f.tournament_id) p) > 0
  ORDER BY f.tournament_id;
$$;



CREATE OR REPLACE FUNCTION public.list_unfired_prize_returns(p_min_age interval, p_limit integer)
 RETURNS TABLE(return_id uuid, tournament_id uuid, queued_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT r.id, r.tournament_id, r.queued_at
  FROM prize_returns r
  JOIN prize_fundings f ON f.id = r.prize_funding_id
   AND f.chip_purchase_id IS NOT NULL
  WHERE r.processed_at IS NULL
    AND r.chip_refund_id IS NULL
    AND r.last_fired_at IS NULL
    AND r.queued_at <= now() - p_min_age
  ORDER BY r.queued_at, r.id
  LIMIT p_limit;
$function$;

-- Returns {"claimed": true, "chip_purchase_id", "amount_cents",
-- "purchase_total_cents", "already_refunded_cents"} or {"claimed": false,
-- "reason": settled | in_flight | no_purchase | not_found}.
-- already_refunded_cents is what earlier settled returns took back from the
-- same purchase, so the caller can tell whether CHIP already holds this one.


CREATE OR REPLACE FUNCTION public.claim_prize_return_fire(p_return_id uuid, p_min_age interval)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_return   prize_returns;
  v_funding  prize_fundings;
  v_refunded integer;
BEGIN
  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_return.processed_at IS NOT NULL OR v_return.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_return.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT * INTO v_funding FROM prize_fundings WHERE id = v_return.prize_funding_id;
  IF v_funding.chip_purchase_id IS NULL OR v_funding.status <> 'paid' THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  SELECT COALESCE(SUM(r.amount_cents), 0)::integer INTO v_refunded
    FROM prize_returns r
    WHERE r.prize_funding_id = v_funding.id
      AND r.id <> v_return.id
      AND r.processed_at IS NOT NULL
      AND r.manual_reference IS NULL;

  UPDATE prize_returns SET last_fired_at = now() WHERE id = p_return_id;

  RETURN jsonb_build_object(
    'claimed', true,
    'chip_purchase_id', v_funding.chip_purchase_id,
    'amount_cents', v_return.amount_cents,
    'purchase_total_cents', v_funding.amount_cents,
    'already_refunded_cents', v_refunded
  );
END;
$function$;



CREATE FUNCTION public.book_prize_return(p_tournament_id uuid, p_amount_cents integer, p_payment_method character varying)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_payment_id uuid;
BEGIN
  INSERT INTO payments (
    type, tournament_id, user_id, organization_id,
    gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
    payment_method, status, paid_at
  )
  SELECT 'prize_return', t.id, NULL, t.organization_id,
         p_amount_cents, 0, p_amount_cents, 'MYR',
         p_payment_method, 'paid', now()
  FROM tournaments t
  WHERE t.id = p_tournament_id
  RETURNING id INTO v_payment_id;

  RETURN v_payment_id;
END;
$function$;

-- Idempotent, as settle_refund: a return already processed is a no-op, a
-- failure leaves it pending for a retry (failed_at stamped once), and a late
-- success beats an earlier failure. newly_settled / newly_failed say whether
-- this call did the work, so the funder and the admins hear once.


CREATE OR REPLACE FUNCTION public.settle_prize_return(p_return_id uuid, p_chip_refund_id character varying, p_paid boolean, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_return     prize_returns;
  v_payment_id uuid;
BEGIN
  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize return % not found', p_return_id USING ERRCODE = 'P0002';
  END IF;

  IF v_return.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'return_id', v_return.id,
      'tournament_id', v_return.tournament_id,
      'already_processed', true,
      'newly_settled', false,
      'newly_failed', false
    );
  END IF;

  IF p_paid THEN
    v_payment_id := book_prize_return(v_return.tournament_id, v_return.amount_cents, p_payment_method);
    UPDATE prize_returns
      SET chip_refund_id = p_chip_refund_id,
          payment_id     = v_payment_id,
          processed_at   = now()
      WHERE id = p_return_id;
  ELSE
    UPDATE prize_returns
      SET failed_at = COALESCE(failed_at, now())
      WHERE id = p_return_id;
  END IF;

  RETURN jsonb_build_object(
    'return_id', v_return.id,
    'tournament_id', v_return.tournament_id,
    'already_processed', false,
    'newly_settled', p_paid,
    'newly_failed', NOT p_paid AND v_return.failed_at IS NULL
  );
END;
$function$;

-- Raises PRIZE_RETURN_NOT_RECORDABLE: settled | in_flight (P0001) or P0002.


CREATE OR REPLACE FUNCTION public.record_manual_prize_return(p_return_id uuid, p_admin_id uuid, p_reference text, p_min_age interval)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_return     prize_returns;
  v_payment_id uuid;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage');
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'PRIZE_RETURN_REFERENCE_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize return % not found', p_return_id USING ERRCODE = 'P0002';
  END IF;

  IF v_return.processed_at IS NOT NULL OR v_return.chip_refund_id IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_RETURN_NOT_RECORDABLE: settled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT refund_fire_due(v_return.last_fired_at, p_min_age) THEN
    RAISE EXCEPTION 'PRIZE_RETURN_NOT_RECORDABLE: in_flight' USING ERRCODE = 'P0001';
  END IF;

  v_payment_id := book_prize_return(v_return.tournament_id, v_return.amount_cents, 'manual');
  UPDATE prize_returns
    SET payment_id       = v_payment_id,
        processed_at     = now(),
        recorded_by      = p_admin_id,
        manual_reference = btrim(p_reference)
    WHERE id = p_return_id;

  RETURN jsonb_build_object(
    'return_id', v_return.id,
    'tournament_id', v_return.tournament_id,
    'already_processed', false,
    'newly_settled', true,
    'newly_failed', false
  );
END;
$function$;



CREATE OR REPLACE FUNCTION public.list_prize_returns(p_min_age interval)
 RETURNS TABLE(return_id uuid, tournament_id uuid, tournament_name character varying, funder_name character varying, funder_email character varying, amount_cents integer, reason prize_return_reason, queued_at timestamp with time zone, last_fired_at timestamp with time zone, failed_at timestamp with time zone, processed_at timestamp with time zone, manual_reference text, chip_purchase_id character varying, fire_due boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT r.id, t.id, t.name, f.funder_name, f.funder_email, r.amount_cents, r.reason,
         r.queued_at, r.last_fired_at, r.failed_at, r.processed_at, r.manual_reference,
         f.chip_purchase_id,
         r.processed_at IS NULL AND refund_fire_due(r.last_fired_at, p_min_age)
  FROM prize_returns r
  JOIN prize_fundings f ON f.id = r.prize_funding_id
  JOIN tournaments t    ON t.id = r.tournament_id
  WHERE r.processed_at IS NULL
     OR r.processed_at >= now() - interval '30 days'
  ORDER BY (r.processed_at IS NULL) DESC, r.queued_at, r.id;
$function$;


-- =============================================
-- TOURNAMENTS STILL AWAITING FUNDING (#612)
-- The daily payout run looks at the dates of a tournament waiting in
-- 'pending_funding', with "today at the venue" resolved in the app:
--   * a set number of days before the registration deadline it reminds the
--     organizer, once (claim_funding_reminder stamps
--     funding_reminder_sent_at, so a retried run never sends it twice;
--     moving the deadline doesn't re-arm it);
--   * once the venue's today reaches the start date it cancels the tournament
--     (cancel_unfunded_tournament). The app then withdraws the open payment
--     links, queues the return of anything already paid in and emails the
--     organizer and the platform admins.
-- release_funded_tournament also refuses to list a tournament whose first day
-- has begun at the venue, and cancel_unfunded_tournament checks it too
-- (tournament_start_instant, 003). A tournament awaiting funding has no
-- registrations, so cancelling it refunds no one. A cancellation request still
-- under review is closed as approved, with no reviewer: an open request would
-- hold back the prize pool's return.
-- =============================================
CREATE OR REPLACE FUNCTION claim_funding_reminder(p_tournament_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE tournaments
    SET funding_reminder_sent_at = now()
    WHERE id = p_tournament_id
      AND status = 'pending_funding'
      AND funding_reminder_sent_at IS NULL;
  RETURN FOUND;
END;
$$;



CREATE OR REPLACE FUNCTION cancel_unfunded_tournament(p_tournament_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status tournament_status;
BEGIN
  SELECT status INTO v_status FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'pending_funding' OR now() < tournament_start_instant(p_tournament_id) THEN
    RETURN false;
  END IF;

  UPDATE tournaments SET status = 'cancelled' WHERE id = p_tournament_id;

  UPDATE tournament_cancellation_requests
    SET status      = 'approved',
        reviewed_by = NULL,
        reviewed_at = now()
    WHERE tournament_id = p_tournament_id
      AND status = 'pending';

  RETURN true;
END;
$$;


-- =============================================
-- REFUNDS ISSUED FROM THE CHIP DASHBOARD (#498)
--
-- A refund made by hand in CHIP's merchant portal, instead of through this app,
-- arrives as a signed payment.refunded webhook that matches no refunds row.
-- Left alone, real money would leave the merchant account while the ledger
-- still counted it as revenue. It is reconciled automatically, and the
-- platform admins are told after.
-- The webhook is signed by CHIP, so it records money that really moved; it
-- can't move any itself. record_out_of_band_refund attaches it to the
-- purchase's registration line items, under the tournament lock:
--
--   * the line items still refundable are the purchase's paid registration
--     lines (each the registration's current payment) with no live refund;
--   * the refunded amount is the sum of all of them  → every one is refunded
--     (the whole purchase refunded at once);
--   * it is one line's amount                       → that line (the first by
--     creation, then id, when several have the same amount: the lines of one
--     purchase are usually created together, and the money is the same);
--   * anything else (a partial refund of a line, or a total we don't
--     recognise)                                    → nothing is booked, and
--     the caller alerts the admins with what was refunded. The ledger only
--     models whole-registration refunds.
--
-- Each attached line gets a refunds row with reason 'chip_dashboard' and no
-- requester, settled at once through settle_refund, which books the mirrored
-- type='refund' ledger row exactly as for a cancellation refund. Every refunds
-- row carries the CHIP refund id. A redelivered webhook finds the refunds row
-- by its CHIP refund id (findRefundForPurchase) and settle_refund does
-- nothing, and this function refuses an id it has already recorded.
--
-- The registration stays confirmed, as for a cancellation refund: whether a
-- refunded player keeps their seat is ops' call, so the admin email says so.
-- =============================================


CREATE OR REPLACE FUNCTION public.record_out_of_band_refund(p_chip_purchase_id character varying, p_chip_refund_id character varying, p_amount_cents integer, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_attempt      checkout_attempts;
  v_targets      uuid[];
  v_all          uuid[];
  v_one          uuid;
  v_remaining    bigint;
  v_refund_id    uuid;
  v_refund_ids   uuid[] := '{}';
  v_registration uuid;
BEGIN
  IF p_chip_refund_id IS NULL OR btrim(p_chip_refund_id) = '' THEN
    RAISE EXCEPTION 'a CHIP refund id is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM refunds WHERE chip_refund_id = p_chip_refund_id) THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded', 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  WITH lines AS (
    SELECT p.registration_id, p.gross_amount_cents, p.created_at, p.id
    FROM payments p
    JOIN registrations r ON r.id = p.registration_id AND r.current_payment_id = p.id
    WHERE p.checkout_attempt_id = v_attempt.id
      AND p.type = 'registration'
      AND p.status = 'paid'
      AND NOT EXISTS (
        SELECT 1 FROM refunds rf WHERE rf.registration_id = p.registration_id
      )
  )
  SELECT COALESCE(SUM(l.gross_amount_cents), 0),
         array_agg(l.registration_id ORDER BY l.created_at, l.id),
         (array_agg(l.registration_id ORDER BY l.created_at, l.id)
            FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
  FROM lines l;

  IF p_amount_cents IS NOT NULL AND v_remaining > 0 AND p_amount_cents = v_remaining THEN
    v_targets := v_all;
  ELSIF v_one IS NOT NULL THEN
    v_targets := ARRAY[v_one];
  END IF;

  IF v_targets IS NULL THEN
    RETURN jsonb_build_object(
      'recorded',        false,
      'reason',          'unmatched',
      'tournament_id',   v_attempt.tournament_id,
      'refundable_cents', v_remaining
    );
  END IF;

  FOREACH v_registration IN ARRAY v_targets LOOP
    INSERT INTO refunds (registration_id, refund_amount_cents, reason, requested_by, requested_at)
    SELECT r.id, p.gross_amount_cents, 'chip_dashboard', NULL, now()
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = v_registration
    RETURNING id INTO v_refund_id;

    PERFORM settle_refund(v_refund_id, p_chip_refund_id, true, p_payment_method);

    v_refund_ids := v_refund_ids || v_refund_id;
  END LOOP;

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_targets),
    'amount_cents',     p_amount_cents
  );
END;
$function$;


-- =============================================
-- CHARGEBACKS (#916)
-- The rules are with the chargebacks table (001). Every write takes the
-- tournament lock first, the order every payout and refund function uses.
-- =============================================
-- What of one prize funding purchase has been charged back and not reversed.
CREATE OR REPLACE FUNCTION prize_funding_charged_back_cents(p_prize_funding_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(p.gross_amount_cents), 0)::integer
  FROM chargebacks cb
  JOIN payments p ON p.chargeback_id = cb.id AND p.status = 'paid'
  WHERE cb.prize_funding_id = p_prize_funding_id;
$$;

-- Records a payment.charged_back. Returns jsonb:
--   {recorded:false, reason:'unknown_purchase'}            no attempt or funding has the purchase
--   {recorded:false, reason:'already_recorded', ...}       a redelivery
--   {recorded:true, chargeback_id, tournament_id, kind, booked_cents,
--    organizer_loss_cents, registration_ids, shortfall_cents}
-- booked_cents 0 means the amount matched no lines: recorded, open, unbooked.
-- shortfall_cents is what the organizer now owes back (registration) or what
-- the pool has paid out beyond what it still holds (prize funding).


CREATE OR REPLACE FUNCTION public.record_chargeback(p_chip_payment_id character varying, p_chip_purchase_id character varying, p_amount_cents integer, p_payment_method character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_attempt    checkout_attempts;
  v_funding    prize_fundings;
  v_tournament uuid;
  v_existing   uuid;
  v_cb_id      uuid;
  v_remaining  bigint;
  v_all        uuid[];
  v_one        uuid;
  v_targets    uuid[];
  v_booked     integer := 0;
  v_loss       integer := 0;
  v_regs       uuid[] := '{}';
  v_shortfall  integer := 0;
BEGIN
  IF p_chip_payment_id IS NULL OR btrim(p_chip_payment_id) = '' THEN
    RAISE EXCEPTION 'a CHIP payment id is required' USING ERRCODE = '22023';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'a positive chargeback amount is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF FOUND THEN
    v_tournament := v_attempt.tournament_id;
  ELSE
    SELECT * INTO v_funding FROM prize_fundings WHERE chip_purchase_id = p_chip_purchase_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
    END IF;
    v_tournament := v_funding.tournament_id;
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_tournament FOR UPDATE;

  SELECT id INTO v_existing FROM chargebacks WHERE chip_payment_id = p_chip_payment_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_existing, 'tournament_id', v_tournament
    );
  END IF;

  INSERT INTO chargebacks (
    chip_payment_id, chip_purchase_id, tournament_id,
    checkout_attempt_id, prize_funding_id, amount_cents, payment_method
  ) VALUES (
    p_chip_payment_id, p_chip_purchase_id, v_tournament,
    v_attempt.id, v_funding.id, p_amount_cents, p_payment_method
  ) RETURNING id INTO v_cb_id;

  IF v_attempt.id IS NOT NULL THEN
    WITH lines AS (
      SELECT p.id, p.gross_amount_cents, p.created_at
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND p.type = 'registration'
        AND p.status = 'paid'
        AND NOT EXISTS (
          SELECT 1 FROM refunds rf
          WHERE rf.registration_id = p.registration_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM payments c
          WHERE c.type = 'chargeback' AND c.status = 'paid'
            AND c.registration_id = p.registration_id
        )
    )
    SELECT COALESCE(SUM(l.gross_amount_cents), 0),
           array_agg(l.id ORDER BY l.created_at, l.id),
           (array_agg(l.id ORDER BY l.created_at, l.id)
              FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
      INTO v_remaining, v_all, v_one
    FROM lines l;

    IF v_remaining > 0 AND p_amount_cents = v_remaining THEN
      v_targets := v_all;
    ELSIF v_one IS NOT NULL THEN
      v_targets := ARRAY[v_one];
    END IF;

    IF v_targets IS NOT NULL THEN
      INSERT INTO payments (
        type, tournament_id, registration_id, user_id, organization_id,
        gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
        payment_method, status, paid_at, chargeback_id
      )
      SELECT 'chargeback', p.tournament_id, p.registration_id, p.user_id, p.organization_id,
             p.gross_amount_cents, p.platform_fee_cents, p.net_amount_cents, p.currency,
             COALESCE(p_payment_method, p.payment_method), 'paid', now(), v_cb_id
      FROM payments p
      WHERE p.id = ANY (v_targets);

      SELECT COALESCE(SUM(gross_amount_cents), 0), COALESCE(SUM(net_amount_cents), 0),
             array_agg(registration_id ORDER BY created_at, id)
        INTO v_booked, v_loss, v_regs
      FROM payments WHERE chargeback_id = v_cb_id;
    END IF;

    SELECT GREATEST(0, -COALESCE(SUM(s.net_payout_cents), 0))::integer INTO v_shortfall
    FROM tournament_payout_summary s WHERE s.tournament_id = v_tournament;
  ELSE
    IF v_funding.status = 'paid' THEN
      v_booked := LEAST(p_amount_cents, v_funding.amount_cents - prize_funding_charged_back_cents(v_funding.id));
      IF v_booked > 0 THEN
        INSERT INTO payments (
          type, tournament_id, organization_id,
          gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
          payment_method, status, paid_at, chargeback_id
        )
        SELECT 'chargeback', p.tournament_id, p.organization_id,
               v_booked, 0, v_booked, p.currency,
               COALESCE(p_payment_method, p.payment_method), 'paid', now(), v_cb_id
        FROM payments p
        WHERE p.id = v_funding.payment_id;
      ELSE
        v_booked := 0;
      END IF;
    END IF;

    SELECT GREATEST(0, -COALESCE(pp.balance_cents, 0)) INTO v_shortfall
    FROM prize_pool_position(v_tournament) pp;
  END IF;

  RETURN jsonb_build_object(
    'recorded',             true,
    'chargeback_id',        v_cb_id,
    'tournament_id',        v_tournament,
    'kind',                 CASE WHEN v_attempt.id IS NOT NULL THEN 'registration' ELSE 'prize_funding' END,
    'booked_cents',         v_booked,
    'organizer_loss_cents', v_loss,
    'registration_ids',     to_jsonb(COALESCE(v_regs, '{}')),
    'shortfall_cents',      COALESCE(v_shortfall, 0)
  );
END;
$function$;

-- Records a payment.chargeback_reversed. Returns jsonb:
--   {recorded:false, reason:'unknown_chargeback'}       nothing to reverse
--   {recorded:false, reason:'already_recorded', ...}    a redelivery
--   {recorded:true, chargeback_id, tournament_id, kind, restored_cents}


CREATE OR REPLACE FUNCTION record_chargeback_reversal(p_chip_payment_id character varying, p_chip_purchase_id character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id       uuid;
  v_cb       chargebacks;
  v_restored integer;
BEGIN
  SELECT id INTO v_id FROM chargebacks
  WHERE chip_payment_id = p_chip_payment_id OR reversal_chip_payment_id = p_chip_payment_id;

  IF v_id IS NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END INTO v_id
    FROM chargebacks
    WHERE chip_purchase_id = p_chip_purchase_id AND status <> 'reversed';
  END IF;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_chargeback');
  END IF;

  PERFORM 1 FROM tournaments
  WHERE id = (SELECT tournament_id FROM chargebacks WHERE id = v_id) FOR UPDATE;
  SELECT * INTO v_cb FROM chargebacks WHERE id = v_id FOR UPDATE;

  IF v_cb.status = 'reversed' THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_cb.id, 'tournament_id', v_cb.tournament_id
    );
  END IF;

  UPDATE chargebacks
  SET status = 'reversed',
      resolved_at = now(),
      resolved_by = NULL,
      reversal_chip_payment_id = CASE
        WHEN p_chip_payment_id IS DISTINCT FROM chip_payment_id THEN p_chip_payment_id
      END
  WHERE id = v_cb.id;

  WITH restored AS (
    UPDATE payments SET status = 'failed', paid_at = NULL
    WHERE chargeback_id = v_cb.id AND status = 'paid'
    RETURNING gross_amount_cents
  )
  SELECT COALESCE(SUM(gross_amount_cents), 0)::integer INTO v_restored FROM restored;

  RETURN jsonb_build_object(
    'recorded',       true,
    'chargeback_id',  v_cb.id,
    'tournament_id',  v_cb.tournament_id,
    'kind',           CASE WHEN v_cb.checkout_attempt_id IS NOT NULL THEN 'registration' ELSE 'prize_funding' END,
    'restored_cents', v_restored
  );
END;
$function$;

-- An admin closes an open chargeback as lost: the dispute is final and the
-- booked loss stands. It stops blocking payouts. Returns NULL on success, else
-- 'not_found' or 'not_open'.
CREATE OR REPLACE FUNCTION close_chargeback(p_chargeback_id uuid, p_admin_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cb chargebacks;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage');
  PERFORM 1 FROM tournaments
  WHERE id = (SELECT tournament_id FROM chargebacks WHERE id = p_chargeback_id) FOR UPDATE;
  SELECT * INTO v_cb FROM chargebacks WHERE id = p_chargeback_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_cb.status <> 'open' THEN
    RETURN 'not_open';
  END IF;
  UPDATE chargebacks
  SET status = 'lost', resolved_at = now(), resolved_by = p_admin_id
  WHERE id = p_chargeback_id;
  RETURN NULL;
END;
$$;

-- Chargebacks, open first, for /admin/chargebacks, or one tournament's for its
-- manage page.
CREATE OR REPLACE FUNCTION list_chargebacks(p_tournament_id uuid DEFAULT NULL)
RETURNS TABLE (
  id                   uuid,
  status               chargeback_status,
  kind                 text,
  tournament_id        uuid,
  tournament_name      text,
  organization_name    text,
  payer_name           text,
  player_names         text[],
  amount_cents         integer,
  booked_cents         integer,
  organizer_loss_cents integer,
  payment_method       text,
  opened_at            timestamptz,
  resolved_at          timestamptz,
  shortfall_cents      integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    cb.id,
    cb.status,
    CASE WHEN cb.checkout_attempt_id IS NOT NULL THEN 'registration' ELSE 'prize_funding' END,
    cb.tournament_id,
    t.name::text,
    o.name::text,
    COALESCE(
      f.funder_name::text,
      NULLIF(concat_ws(' ', payer.first_name, payer.last_name), '')
    ),
    COALESCE((
      SELECT array_agg(concat_ws(' ', u.first_name, u.last_name) ORDER BY p.created_at, p.id)
      FROM payments p
      JOIN registrations r ON r.id = p.registration_id
      JOIN player_profiles u ON u.id = r.player_id
      WHERE p.chargeback_id = cb.id
    ), '{}'),
    cb.amount_cents,
    COALESCE((SELECT SUM(p.gross_amount_cents) FROM payments p WHERE p.chargeback_id = cb.id), 0)::integer,
    COALESCE((
      SELECT SUM(p.net_amount_cents) FROM payments p
      WHERE p.chargeback_id = cb.id AND p.registration_id IS NOT NULL
    ), 0)::integer,
    cb.payment_method::text,
    cb.opened_at,
    cb.resolved_at,
    CASE
      WHEN cb.checkout_attempt_id IS NOT NULL THEN GREATEST(0, -COALESCE((
        SELECT SUM(s.net_payout_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = cb.tournament_id
      ), 0))::integer
      ELSE GREATEST(0, -COALESCE((
        SELECT pp.balance_cents FROM prize_pool_position(cb.tournament_id) pp
      ), 0))::integer
    END
  FROM chargebacks cb
  JOIN tournaments t ON t.id = cb.tournament_id
  LEFT JOIN organizations o ON o.id = t.organization_id
  LEFT JOIN prize_fundings f ON f.id = cb.prize_funding_id
  LEFT JOIN checkout_attempts a ON a.id = cb.checkout_attempt_id
  LEFT JOIN player_profiles payer ON payer.user_id = a.payer_user_id
  WHERE p_tournament_id IS NULL OR cb.tournament_id = p_tournament_id
  ORDER BY cb.status = 'open' DESC, cb.opened_at DESC, cb.id;
$$;

-- =============================================
-- RECORD A PAYOUT ADJUSTMENT (#991)
-- Books money an organizer paid back as a paid 'adjustment' ledger row on the
-- tournament, against its organizing organization. Server-only: the admin API
-- passes the signed-in admin as p_admin_id, who is the audit log's actor.
-- Errors:
--   ADJUSTMENT_FORBIDDEN (42501)          p_admin_id lacks platform.manage
--   ADJUSTMENT_AMOUNT_INVALID (22023)     not a positive amount
--   ADJUSTMENT_REFERENCE_REQUIRED (22023) blank reference
--   P0002                                 no such tournament
-- Locking the tournament serializes it with review_tournament_cancellation,
-- which reads the adjustment total.
-- =============================================
CREATE OR REPLACE FUNCTION record_payout_adjustment(
  p_tournament_id uuid,
  p_amount_cents  integer,
  p_reference     text,
  p_admin_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org     uuid;
  v_payment uuid;
BEGIN
  PERFORM assert_platform_permission(p_admin_id, 'platform.manage', 'ADJUSTMENT_FORBIDDEN');
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'ADJUSTMENT_AMOUNT_INVALID: the amount must be positive, got %', p_amount_cents
      USING ERRCODE = '22023';
  END IF;
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'ADJUSTMENT_REFERENCE_REQUIRED: give the bank or transfer reference'
      USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO v_org FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('app.audit_actor', p_admin_id::text, true);
  PERFORM set_config('app.audit_context', 'record_payout_adjustment', true);

  INSERT INTO payments (
    type, tournament_id, organization_id,
    gross_amount_cents, platform_fee_cents, net_amount_cents,
    payment_method, status, paid_at, manual_reference
  ) VALUES (
    'adjustment', p_tournament_id, v_org,
    p_amount_cents, 0, p_amount_cents,
    'manual', 'paid', now(), btrim(p_reference)
  )
  RETURNING id INTO v_payment;

  PERFORM set_config('app.audit_actor', '', true);
  PERFORM set_config('app.audit_context', '', true);

  RETURN jsonb_build_object(
    'payment_id',    v_payment,
    'tournament_id', p_tournament_id,
    'amount_cents',  p_amount_cents
  );
END;
$$;


-- =============================================
-- TOURNAMENT RESCHEDULES (#592)
-- The flow is with tournament_reschedule_requests (001).
-- =============================================
-- entry_fees with every additional tier's valid_until removed: what the guard
-- compares while a reschedule moves those dates, so nothing else in the fees
-- can change with them.
CREATE OR REPLACE FUNCTION entry_fees_without_validity(p_fees jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_fees -> 'additional') = 'array' THEN
      jsonb_set(p_fees, '{additional}', COALESCE((
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(e) = 'object' THEN e - 'valid_until' ELSE e END ORDER BY ord)
        FROM jsonb_array_elements(p_fees -> 'additional') WITH ORDINALITY AS x(e, ord)
      ), '[]'::jsonb))
    ELSE p_fees
  END;
$$;

-- entry_fees with every additional tier's valid_until moved by p_days. A tier
-- without one (or with JSON null) is left as it is. Written back in the shape
-- the wizard stores (an ISO instant with an explicit offset).
CREATE OR REPLACE FUNCTION shift_entry_fee_validity(p_fees jsonb, p_days integer)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_fees -> 'additional') = 'array' THEN
      jsonb_set(p_fees, '{additional}', COALESCE((
        SELECT jsonb_agg(
          CASE
            WHEN jsonb_typeof(e) = 'object' AND jsonb_typeof(e -> 'valid_until') = 'string' THEN
              jsonb_set(e, '{valid_until}', to_jsonb(to_char(
                ((e ->> 'valid_until')::timestamptz + make_interval(days => p_days)) AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS"+00:00"'
              )))
            ELSE e
          END
          ORDER BY ord)
        FROM jsonb_array_elements(p_fees -> 'additional') WITH ORDINALITY AS x(e, ord)
      ), '[]'::jsonb))
    ELSE p_fees
  END;
$$;

-- =============================================
-- REVIEW TOURNAMENT RESCHEDULE
-- A platform admin approves or rejects an organizer's request to move a paid
-- tournament. Approve, in one transaction under the tournament lock:
--   * re-checks the request still applies: the tournament is published, hasn't
--     started, still has the dates the request was filed against, and the new
--     start is in the future and within 6 months of the original start;
--   * refuses while organizer money has left or is leaving;
--   * moves start_date, end_date, registration_deadline, an early close and
--     the fee tiers' valid_until by the start date's shift;
--   * opens a keep-or-refund choice for every confirmed, paid player;
--   * sets the choice deadline: 7 days from now, or the new start if sooner.
-- Reject records the reason and changes nothing else.
--
-- Errors: P0002 not found; P0001 already reviewed; P0001 with a sentinel:
--   RESCHEDULE_NOT_ALLOWED: <tournament_not_published | tournament_started |
--     dates_changed | new_start_not_future | new_start_too_late>
--   RESCHEDULE_BLOCKED_BY_PAYOUT: <detail>
-- =============================================
CREATE OR REPLACE FUNCTION review_tournament_reschedule(
  p_request_id        uuid,
  p_reviewer_id       uuid,
  p_action            text,
  p_rejection_reason  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request      tournament_reschedule_requests;
  v_tournament   tournaments;
  v_now          timestamptz := now();
  v_shift        integer;
  v_new_deadline timestamptz;
  v_choice_until timestamptz;
  v_choices      integer := 0;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_platform_permission(p_reviewer_id, 'platform.manage');

  SELECT * INTO v_request
    FROM tournament_reschedule_requests
    WHERE id = p_request_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reschedule request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'reschedule request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'reject' THEN
    IF p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '' THEN
      RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
    END IF;

    UPDATE tournament_reschedule_requests
      SET status = 'rejected',
          reviewed_by = p_reviewer_id,
          reviewed_at = v_now,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'id', v_request.id,
      'tournament_id', v_request.tournament_id,
      'status', 'rejected',
      'reviewed_at', v_now
    );
  END IF;

  SELECT * INTO v_tournament
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;

  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF (v_tournament.start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.start_date <> v_request.old_start_date
     OR v_tournament.end_date <> v_request.old_end_date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: dates_changed' USING ERRCODE = 'P0001';
  END IF;
  IF (v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_not_future' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.new_start_date > (v_request.old_start_date + interval '6 months')::date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_too_late' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = v_tournament.id
      AND p.type = 'organizer_payout'
      AND p.status = 'paid'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout has been sent' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payouts po
    WHERE po.tournament_id = v_tournament.id AND po.status = 'processing'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout is being sent' USING ERRCODE = 'P0001';
  END IF;

  v_shift := v_request.new_start_date - v_request.old_start_date;
  v_new_deadline := v_tournament.registration_deadline + make_interval(days => v_shift);
  IF v_tournament.published_at IS NOT NULL AND v_new_deadline < v_tournament.published_at THEN
    v_new_deadline := v_tournament.published_at;
  END IF;
  IF v_new_deadline > (v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone) THEN
    v_new_deadline := v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone;
  END IF;

  PERFORM set_config('app.reschedule_tournament_id', v_tournament.id::text, true);

  UPDATE tournaments
    SET start_date = v_request.new_start_date,
        end_date = v_request.new_end_date,
        registration_deadline = v_new_deadline,
        registration_closed_at = CASE
          WHEN registration_closed_at IS NULL THEN NULL
          WHEN registration_closed_at >= registration_deadline THEN v_new_deadline
          ELSE LEAST(registration_closed_at, v_new_deadline)
        END,
        entry_fees = shift_entry_fee_validity(entry_fees, v_shift)
    WHERE id = v_tournament.id;

  PERFORM set_config('app.reschedule_tournament_id', '', true);

  v_choice_until := LEAST(
    v_now + interval '7 days',
    v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone
  );

  UPDATE tournament_reschedule_requests
    SET status = 'approved',
        reviewed_by = p_reviewer_id,
        reviewed_at = v_now,
        rejection_reason = NULL,
        choice_deadline = v_choice_until
    WHERE id = p_request_id;

  INSERT INTO tournament_reschedule_choices (request_id, registration_id)
  SELECT p_request_id, r.id
  FROM registrations r
  JOIN payments p ON p.id = r.current_payment_id
  WHERE r.tournament_id = v_tournament.id
    AND r.status = 'confirmed'
    AND p.type = 'registration'
    AND p.status = 'paid';
  GET DIAGNOSTICS v_choices = ROW_COUNT;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', 'approved',
    'reviewed_at', v_now,
    'choice_deadline', v_choice_until,
    'old_start_date', v_request.old_start_date,
    'old_end_date', v_request.old_end_date,
    'new_start_date', v_request.new_start_date,
    'new_end_date', v_request.new_end_date,
    'choices_opened', v_choices
  );
END;
$$;

-- =============================================
-- CHOOSE RESCHEDULE OPTION
-- A player (or their guardian) answers the choice an approved reschedule
-- opened on their registration:
--   keep    stays on the new dates. May still be changed to refund before the
--           deadline.
--   refund  final. Queues a full refund of what the registration's paid
--           payment charged (reason 'tournament_rescheduled', fired by the
--           refund sweep) and withdraws the registration, freeing the seat.
-- p_actor_id is checked here as well as in the route: the participant, or an
-- active guardian of theirs.
--
-- Errors: P0002 no choice on this registration; P0001 with a sentinel:
--   RESCHEDULE_CHOICE_FORBIDDEN
--   RESCHEDULE_CHOICE_CLOSED: <deadline_passed | already_refunded |
--     tournament_cancelled | registration_not_confirmed>
-- =============================================


CREATE OR REPLACE FUNCTION choose_reschedule_option(p_registration_id uuid, p_actor_id uuid, p_choice reschedule_choice)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_choice        tournament_reschedule_choices;
  v_request       tournament_reschedule_requests;
  v_registration  registrations;
  v_status        tournament_status;
  v_amount        integer;
  v_refund_id     uuid;
  v_now           timestamptz := now();
BEGIN
  IF p_choice IS NULL THEN
    RAISE EXCEPTION 'a choice is required' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_choice
    FROM tournament_reschedule_choices c
    JOIN tournament_reschedule_requests q ON q.id = c.request_id
    WHERE c.registration_id = p_registration_id
      AND q.status = 'approved'
    ORDER BY q.reviewed_at DESC
    LIMIT 1
    FOR UPDATE OF c;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reschedule choice for registration %', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request FROM tournament_reschedule_requests WHERE id = v_choice.request_id;

  SELECT * INTO v_registration FROM registrations WHERE id = p_registration_id FOR UPDATE;

  IF p_actor_id IS NULL OR NOT (
    p_actor_id = (SELECT user_id FROM player_profiles WHERE id = v_registration.player_id)
    OR EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.guardian_user_id = p_actor_id
        AND g.dependent_player_id = v_registration.player_id
        AND g.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  IF v_choice.choice = 'refund' THEN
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
    SELECT p.gross_amount_cents INTO v_amount
      FROM payments p
      WHERE p.id = v_registration.current_payment_id
        AND p.type = 'registration'
        AND p.status = 'paid';

    IF v_amount IS NULL THEN
      RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO refunds (
      registration_id, refund_amount_cents, reason, requested_by, requested_at
    )
    VALUES (p_registration_id, v_amount, 'tournament_rescheduled', p_actor_id, v_now)
    ON CONFLICT (registration_id) DO NOTHING
    RETURNING id INTO v_refund_id;

    IF v_refund_id IS NULL THEN
      SELECT id INTO v_refund_id
        FROM refunds
        WHERE registration_id = p_registration_id;
    END IF;

    UPDATE registrations
      SET status = 'withdrawn',
          cancelled_at = v_now,
          cancellation_reason = 'rescheduled_refund'
      WHERE id = p_registration_id;
  END IF;

  UPDATE tournament_reschedule_choices
    SET choice = p_choice,
        chosen_by = p_actor_id,
        chosen_at = v_now,
        refund_id = v_refund_id
    WHERE request_id = v_choice.request_id
      AND registration_id = p_registration_id;

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'tournament_id', v_registration.tournament_id,
    'request_id', v_choice.request_id,
    'choice', p_choice,
    'refund_id', v_refund_id,
    'chosen_at', v_now
  );
END;
$function$;

-- =============================================
-- EXECUTE PRIVILEGES — SERVER-ONLY FUNCTIONS
-- Same reasoning as the block at the end of 003_functions_triggers.sql: the
-- checkout route, CHIP webhook and expiry/refund jobs call these SECURITY
-- DEFINER functions through the service role, with ids a client could forge. Left
-- executable by clients, anyone could settle their own registration as paid,
-- settle refunds, list pending or stuck refunds across every organization (with
-- player emails), stamp a refund as fired so a real retry is refused, mark their own
-- payout bank account verified, or book and queue payouts. The read-only payout
-- functions are revoked too: they reveal any organization's balance.
--
-- compute_registration_amounts is not SECURITY DEFINER (pure arithmetic) and is
-- left as is.
-- =============================================
REVOKE EXECUTE ON FUNCTION start_checkout(uuid, uuid, jsonb)  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_checkout_attempt           FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION expire_stale_pending_payments     FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_unfired_cancellation_refunds FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_refund                     FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_refund_fire                 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_stuck_refunds                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_bank_account_verification  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION available_payout_cents            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION tournament_payout_block_reason    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION queue_payout                      FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION early_payout_cap                  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION early_payout_problem              FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION request_early_payout              FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION review_payout_request             FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_payout_send                 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_payout                     FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_organization_payout_overview FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_pending_payout_nominations   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_admin_payout_candidates      FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_payable_tournaments          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_pool_position               FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION available_prize_pool_cents        FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_pool_blocks_registration    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_prize_funding              FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION set_prize_funder_contacts         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION release_funded_tournament         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION reconcile_prize_funding_requests  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION enter_prize_award                 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION review_prize_award                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_prize_award_send            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_prize_award                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION review_bank_account_name FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION self_managed_minor FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION assert_participant_not_self_managed_minor FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION assert_payer_acts_for FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION withdraw_prize_award FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_payees FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION schedule_commission_change FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cancel_commission_change FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_claim_deadline FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION forfeit_expired_prize_awards FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_returns_in_flight_cents FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_pool_returnable FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION queue_prize_pool_return FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_prize_pool_return_candidates FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_unfired_prize_returns FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_prize_return_fire FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION book_prize_return FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_prize_return FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_manual_prize_return FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_prize_returns FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_funding_reminder FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cancel_unfunded_tournament FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_out_of_band_refund FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_funding_charged_back_cents FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_chargeback FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_chargeback_reversal FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION close_chargeback FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_chargebacks FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_payout_adjustment FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION review_tournament_reschedule FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION choose_reschedule_option FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION start_checkout(uuid, uuid, jsonb)  TO service_role;
GRANT EXECUTE ON FUNCTION settle_checkout_attempt           TO service_role;
GRANT EXECUTE ON FUNCTION expire_stale_pending_payments     TO service_role;
GRANT EXECUTE ON FUNCTION list_unfired_cancellation_refunds TO service_role;
GRANT EXECUTE ON FUNCTION settle_refund                     TO service_role;
GRANT EXECUTE ON FUNCTION claim_refund_fire                 TO service_role;
GRANT EXECUTE ON FUNCTION list_stuck_refunds                TO service_role;
GRANT EXECUTE ON FUNCTION settle_bank_account_verification  TO service_role;
GRANT EXECUTE ON FUNCTION available_payout_cents            TO service_role;
GRANT EXECUTE ON FUNCTION tournament_payout_block_reason    TO service_role;
GRANT EXECUTE ON FUNCTION queue_payout                      TO service_role;
GRANT EXECUTE ON FUNCTION early_payout_cap                  TO service_role;
GRANT EXECUTE ON FUNCTION early_payout_problem              TO service_role;
GRANT EXECUTE ON FUNCTION request_early_payout              TO service_role;
GRANT EXECUTE ON FUNCTION review_payout_request             TO service_role;
GRANT EXECUTE ON FUNCTION claim_payout_send                 TO service_role;
GRANT EXECUTE ON FUNCTION settle_payout                     TO service_role;
GRANT EXECUTE ON FUNCTION list_organization_payout_overview TO service_role;
GRANT EXECUTE ON FUNCTION list_pending_payout_nominations   TO service_role;
GRANT EXECUTE ON FUNCTION list_admin_payout_candidates      TO service_role;
GRANT EXECUTE ON FUNCTION list_payable_tournaments          TO service_role;
GRANT EXECUTE ON FUNCTION prize_pool_position               TO service_role;
GRANT EXECUTE ON FUNCTION available_prize_pool_cents        TO service_role;
GRANT EXECUTE ON FUNCTION prize_pool_blocks_registration    TO service_role;
GRANT EXECUTE ON FUNCTION settle_prize_funding              TO service_role;
GRANT EXECUTE ON FUNCTION set_prize_funder_contacts         TO service_role;
GRANT EXECUTE ON FUNCTION release_funded_tournament         TO service_role;
GRANT EXECUTE ON FUNCTION reconcile_prize_funding_requests  TO service_role;
GRANT EXECUTE ON FUNCTION enter_prize_award                 TO service_role;
GRANT EXECUTE ON FUNCTION review_prize_award                TO service_role;
GRANT EXECUTE ON FUNCTION claim_prize_award_send            TO service_role;
GRANT EXECUTE ON FUNCTION settle_prize_award                TO service_role;
GRANT EXECUTE ON FUNCTION review_bank_account_name TO service_role;
GRANT EXECUTE ON FUNCTION self_managed_minor TO service_role;
GRANT EXECUTE ON FUNCTION assert_participant_not_self_managed_minor TO service_role;
GRANT EXECUTE ON FUNCTION assert_payer_acts_for TO service_role;
GRANT EXECUTE ON FUNCTION withdraw_prize_award TO service_role;
GRANT EXECUTE ON FUNCTION prize_payees TO service_role;
GRANT EXECUTE ON FUNCTION schedule_commission_change TO service_role;
GRANT EXECUTE ON FUNCTION cancel_commission_change TO service_role;
GRANT EXECUTE ON FUNCTION prize_claim_deadline TO service_role;
GRANT EXECUTE ON FUNCTION forfeit_expired_prize_awards TO service_role;
GRANT EXECUTE ON FUNCTION prize_returns_in_flight_cents TO service_role;
GRANT EXECUTE ON FUNCTION prize_pool_returnable TO service_role;
GRANT EXECUTE ON FUNCTION queue_prize_pool_return TO service_role;
GRANT EXECUTE ON FUNCTION list_prize_pool_return_candidates TO service_role;
GRANT EXECUTE ON FUNCTION list_unfired_prize_returns TO service_role;
GRANT EXECUTE ON FUNCTION claim_prize_return_fire TO service_role;
GRANT EXECUTE ON FUNCTION book_prize_return TO service_role;
GRANT EXECUTE ON FUNCTION settle_prize_return TO service_role;
GRANT EXECUTE ON FUNCTION record_manual_prize_return TO service_role;
GRANT EXECUTE ON FUNCTION list_prize_returns TO service_role;
GRANT EXECUTE ON FUNCTION claim_funding_reminder TO service_role;
GRANT EXECUTE ON FUNCTION cancel_unfunded_tournament TO service_role;
GRANT EXECUTE ON FUNCTION record_out_of_band_refund TO service_role;
GRANT EXECUTE ON FUNCTION prize_funding_charged_back_cents TO service_role;
GRANT EXECUTE ON FUNCTION record_chargeback TO service_role;
GRANT EXECUTE ON FUNCTION record_chargeback_reversal TO service_role;
GRANT EXECUTE ON FUNCTION close_chargeback TO service_role;
GRANT EXECUTE ON FUNCTION list_chargebacks TO service_role;
GRANT EXECUTE ON FUNCTION record_payout_adjustment TO service_role;
GRANT EXECUTE ON FUNCTION review_tournament_reschedule TO service_role;
GRANT EXECUTE ON FUNCTION choose_reschedule_option TO service_role;

-- fix_commission_rate is a SECURITY DEFINER trigger function (see the block at
-- the end of 003).
REVOKE EXECUTE ON FUNCTION fix_tournament_commission_rate() FROM PUBLIC, anon, authenticated;
