-- =============================================================================
-- One payment covering several registrations (#506).
--
-- A guardian entering themselves and two dependents in one tournament now pays
-- once. Until now a registration payment row did three jobs: it was the CHIP
-- purchase, the attempt (pending → paid | failed, superseded on retry, rescued
-- by a late paid), and the line item (commission split, refund target, payout
-- attribution). With several participants per purchase the first two belong to
-- the purchase and only the third stays per registration, so:
--
--   checkout_attempts   one row per CHIP purchase: who pays, the total, the
--                       CHIP purchase id and link, and the attempt's status.
--   payments            still one 'registration' row per participant per
--                       attempt (the line item), now pointing at its attempt
--                       through checkout_attempt_id. Registration rows no
--                       longer carry chip_transaction_id or checkout_url: the
--                       purchase lives on the attempt only. Every other payment
--                       type (refunds, payouts, prize money) keeps using those
--                       columns as before.
--
-- A cart covers a single tournament. One purchase never pays two organisers,
-- so tournament_payout_summary, refunds.registration_id and
-- registrations.current_payment_id are unchanged.
--
-- Backfill: every existing registration payment becomes an attempt of its own,
-- with the same id as the payment. CHIP purchases created before this
-- migration carry the payment id as their `reference`, so a webhook that falls
-- back to the reference still finds the attempt. The payer is payments.user_id,
-- which has recorded the payer since #708.
--
-- Functions:
--   start_checkout             creates or resumes every registration in the
--                              cart, supersedes the attempts they were on, and
--                              inserts one attempt with a line item each.
--                              Capacity is all or nothing: if the cart doesn't
--                              fit, nothing is created.
--   settle_checkout_attempt    settles the whole purchase. The amount guard
--                              compares CHIP's total with the attempt's total.
--                              Real money wins as before: a late paid rescues
--                              every registration on the attempt.
--   expire_stale_pending_payments  expires a cart as a unit: expiring one of
--                              its registrations expires its siblings too.
--
-- create_registration_with_payment, start_new_payment_attempt and
-- settle_registration_payment stay, with the same arguments and results, as
-- the one-registration forms of the functions above. The app calls the new
-- functions; scripts and the SQL tests still use these.
--
-- registrations.registered_by is still written, but checkout_attempts.
-- payer_user_id now records who registered whom, per attempt and next to the
-- money. registered_by is dropped in a later migration.
-- =============================================================================

CREATE TABLE checkout_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id     uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  payer_user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  status            payment_status NOT NULL DEFAULT 'pending',
  total_gross_cents integer NOT NULL CHECK (total_gross_cents >= 0),
  currency          varchar(3) NOT NULL DEFAULT 'MYR',
  chip_purchase_id  varchar(255),
  checkout_url      text,
  payment_method    varchar(50),
  due_at            timestamptz NOT NULL,
  paid_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE checkout_attempts IS
  'One CHIP purchase for one or more registrations in a single tournament (#506). Line items are the payments rows with this checkout_attempt_id.';
COMMENT ON COLUMN checkout_attempts.payer_user_id IS
  'Who started this attempt and whose money it is. Same person as payments.user_id on every line item.';

ALTER TABLE payments
  ADD COLUMN checkout_attempt_id uuid REFERENCES checkout_attempts(id) ON DELETE RESTRICT;

INSERT INTO checkout_attempts (
  id, tournament_id, payer_user_id, status, total_gross_cents, currency,
  chip_purchase_id, checkout_url, payment_method, due_at, paid_at, created_at
)
SELECT p.id, p.tournament_id, p.user_id, p.status, p.gross_amount_cents, p.currency,
       p.chip_transaction_id, p.checkout_url, p.payment_method,
       p.created_at + interval '10 minutes', p.paid_at, p.created_at
FROM payments p
WHERE p.type = 'registration';

UPDATE payments
SET checkout_attempt_id = id,
    chip_transaction_id = NULL,
    checkout_url        = NULL
WHERE type = 'registration';

ALTER TABLE payments
  ADD CONSTRAINT chk_registration_payment_attempt
    CHECK ((type = 'registration') = (checkout_attempt_id IS NOT NULL)),
  ADD CONSTRAINT chk_registration_purchase_on_attempt
    CHECK (type <> 'registration' OR (chip_transaction_id IS NULL AND checkout_url IS NULL));

CREATE UNIQUE INDEX idx_checkout_attempts_chip_purchase ON checkout_attempts (chip_purchase_id)
  WHERE chip_purchase_id IS NOT NULL;
CREATE INDEX idx_checkout_attempts_tournament_status ON checkout_attempts (tournament_id, status);
CREATE INDEX idx_checkout_attempts_payer ON checkout_attempts (payer_user_id);
CREATE INDEX idx_payments_checkout_attempt ON payments (checkout_attempt_id)
  WHERE checkout_attempt_id IS NOT NULL;

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON checkout_attempts
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- Same readers as payments: the payer (and whoever acts for them), the
-- organising org's payment viewers, and platform admins. Writes go through the
-- service role only.
ALTER TABLE checkout_attempts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Payers can view own checkout attempts"
ON checkout_attempts FOR SELECT
USING (can_act_for(payer_user_id));

CREATE POLICY "Org members can view tournament checkout attempts"
ON checkout_attempts FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = checkout_attempts.tournament_id
      AND has_org_permission(app_user_id(), t.organization_id, 'payment.view')
  )
);

CREATE POLICY "Platform admins full access to checkout attempts"
ON checkout_attempts FOR ALL
USING (has_global_permission(app_user_id(), 'platform.manage'));

-- =============================================
-- START CHECKOUT
-- p_items: [{"user_id": uuid, "fee_tier": text, "amount_cents": int}, ...],
-- one per participant, at most 10, no participant twice. amount_cents is the
-- tier's entry fee; the commission is added here (compute_registration_amounts).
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
CREATE FUNCTION start_checkout(
  p_payer_user_id uuid,
  p_tournament_id uuid,
  p_items         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_items                constant integer := 10;
  v_item                     jsonb;
  v_user_id                  uuid;
  v_fee_tier                 varchar(50);
  v_amount_cents             integer;
  v_user_ids                 uuid[] := ARRAY[]::uuid[];
  v_max                      integer;
  v_commission_rate          smallint;
  v_organizer_commission_pct smallint;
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
    v_user_id      := (v_item ->> 'user_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;
    IF v_user_id IS NULL OR coalesce(v_fee_tier, '') = ''
       OR v_amount_cents IS NULL OR v_amount_cents < 0 THEN
      RAISE EXCEPTION 'INVALID_CART: every participant needs a user_id, a fee_tier and an amount_cents of 0 or more'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_user_id = ANY (v_user_ids) THEN
      RAISE EXCEPTION 'INVALID_CART: participant % is in the cart twice', v_user_id
        USING ERRCODE = 'P0001';
    END IF;
    v_user_ids := v_user_ids || v_user_id;
  END LOOP;

  SELECT max_participants, commission_rate, organizer_commission_pct, organization_id
  INTO v_max, v_commission_rate, v_organizer_commission_pct, v_organization_id
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF prize_pool_blocks_registration(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_POOL_NOT_FUNDED: registration opens once the prize pool is funded'
      USING ERRCODE = 'P0001';
  END IF;

  FOREACH v_user_id IN ARRAY v_user_ids LOOP
    PERFORM assert_participant_not_self_managed_minor(v_user_id);
    PERFORM assert_payer_acts_for(p_payer_user_id, v_user_id);
  END LOOP;

  SELECT array_agg(DISTINCT p.checkout_attempt_id) INTO v_superseded
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND r.user_id = ANY (v_user_ids)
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
      AND user_id = ANY (v_user_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_reg.status IN ('confirmed', 'forfeited') THEN
      RAISE EXCEPTION 'ALREADY_REGISTERED: participant % is already registered for this tournament', v_reg.user_id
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
      AND (r.user_id IS NULL OR NOT (r.user_id = ANY (v_user_ids)));
  END IF;

  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament_id, p_payer_user_id, 0, now() + interval '10 minutes')
  RETURNING id INTO v_attempt_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_user_id      := (v_item ->> 'user_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;

    SELECT * INTO v_amounts
    FROM compute_registration_amounts(
      v_amount_cents, v_commission_rate, v_organizer_commission_pct
    );

    SELECT id INTO v_registration_id
    FROM registrations
    WHERE tournament_id = p_tournament_id
      AND user_id = v_user_id;

    IF v_registration_id IS NULL THEN
      INSERT INTO registrations (user_id, tournament_id, fee_tier, status, registered_by)
      VALUES (v_user_id, p_tournament_id, v_fee_tier, 'pending_payment',
              NULLIF(p_payer_user_id, v_user_id))
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET registered_by       = NULLIF(p_payer_user_id, v_user_id),
          fee_tier            = v_fee_tier,
          status              = 'pending_payment',
          registered_at       = now(),
          cancelled_at        = NULL,
          cancellation_reason = NULL
      WHERE id = v_registration_id;
    END IF;

    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, organizer_commission_cents,
      player_commission_cents, net_amount_cents, fee_tier, currency, status,
      checkout_attempt_id
    ) VALUES (
      'registration', p_tournament_id, v_registration_id, p_payer_user_id, v_organization_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents,
      v_amounts.organizer_commission_cents, v_amounts.player_commission_cents,
      v_amounts.net_amount_cents, v_fee_tier, 'MYR', 'pending',
      v_attempt_id
    )
    RETURNING id INTO v_payment_id;

    UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;

    v_total := v_total + v_amounts.gross_amount_cents;
    v_lines := v_lines || jsonb_build_object(
      'user_id', v_user_id,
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
    'superseded_purchase_ids', coalesce(v_superseded_purchases, '[]'::jsonb),
    'items', v_lines
  );
END;
$$;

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
CREATE FUNCTION settle_checkout_attempt(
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
BEGIN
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
          END IF;
        END LOOP;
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
    'newly_confirmed', to_jsonb(v_newly)
  );
END;
$$;

-- =============================================
-- ONE-REGISTRATION FORMS
-- Same arguments and results as before #506, now going through
-- start_checkout / settle_checkout_attempt. create_registration_with_payment
-- still refuses a participant who already has a registration here (23505), as
-- its INSERT used to; start_new_payment_attempt still refuses a registration
-- that isn't pending_payment, failed_payment or cancelled_payment.
-- =============================================
CREATE OR REPLACE FUNCTION create_registration_with_payment(
  p_user_id        uuid,
  p_tournament_id  uuid,
  p_fee_tier       varchar(50),
  p_amount_cents   integer,
  p_payer_user_id  uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE user_id = p_user_id AND tournament_id = p_tournament_id
  ) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "registrations_user_id_tournament_id_key"'
      USING ERRCODE = 'unique_violation';
  END IF;

  v_result := start_checkout(
    coalesce(p_payer_user_id, p_user_id),
    p_tournament_id,
    jsonb_build_array(jsonb_build_object(
      'user_id', p_user_id, 'fee_tier', p_fee_tier, 'amount_cents', p_amount_cents
    ))
  );

  RETURN jsonb_build_object(
    'registration_id', v_result -> 'items' -> 0 -> 'registration_id',
    'payment_id', v_result -> 'items' -> 0 -> 'payment_id',
    'checkout_attempt_id', v_result -> 'checkout_attempt_id'
  );
END;
$$;

CREATE OR REPLACE FUNCTION start_new_payment_attempt(
  p_registration_id uuid,
  p_fee_tier        varchar(50),
  p_amount_cents    integer,
  p_payer_user_id   uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reg    registrations;
  v_result jsonb;
BEGIN
  SELECT * INTO v_reg FROM registrations WHERE id = p_registration_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration % not found', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  IF v_reg.status NOT IN ('pending_payment', 'failed_payment', 'cancelled_payment') THEN
    RAISE EXCEPTION 'registration % is not resumable (status %)', p_registration_id, v_reg.status
      USING ERRCODE = 'P0001';
  END IF;

  v_result := start_checkout(
    coalesce(p_payer_user_id, v_reg.user_id),
    v_reg.tournament_id,
    jsonb_build_array(jsonb_build_object(
      'user_id', v_reg.user_id, 'fee_tier', p_fee_tier, 'amount_cents', p_amount_cents
    ))
  );

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'payment_id', v_result -> 'items' -> 0 -> 'payment_id',
    'checkout_attempt_id', v_result -> 'checkout_attempt_id'
  );
END;
$$;

CREATE OR REPLACE FUNCTION settle_registration_payment(
  p_payment_id     uuid,
  p_paid           boolean,
  p_amount_cents   integer DEFAULT NULL,
  p_payment_method varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment payments;
  v_result  jsonb;
BEGIN
  SELECT * INTO v_payment FROM payments WHERE id = p_payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment % not found', p_payment_id USING ERRCODE = 'P0002';
  END IF;
  IF v_payment.checkout_attempt_id IS NULL THEN
    RAISE EXCEPTION 'payment % is not a registration payment', p_payment_id USING ERRCODE = 'P0001';
  END IF;

  v_result := settle_checkout_attempt(
    v_payment.checkout_attempt_id, p_paid, p_amount_cents, p_payment_method
  );

  RETURN jsonb_build_object(
    'payment_id', p_payment_id,
    'registration_id', v_payment.registration_id,
    'already_processed', v_result -> 'already_processed',
    'amount_mismatch', v_result -> 'amount_mismatch',
    'newly_confirmed', (v_result -> 'newly_confirmed') ? v_payment.registration_id::text
  );
END;
$$;

-- =============================================
-- EXPIRE STALE PENDING PAYMENTS
-- As before, plus: a registration whose current payment is on the same
-- checkout attempt as one being expired is expired with it, so a cart never
-- ends up half expired. Every registration in a cart shares registered_at
-- (start_checkout runs in one transaction), so the siblings are past the TTL
-- too; the TTL is still checked on each row.
-- =============================================
CREATE OR REPLACE FUNCTION expire_stale_pending_payments(
  p_ttl             interval,
  p_tournament_id   uuid DEFAULT NULL,
  p_registration_id uuid DEFAULT NULL,
  p_user_id         uuid DEFAULT NULL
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
    LEFT JOIN payments p ON p.id = r.current_payment_id
    WHERE r.status = 'pending_payment'
      AND r.registered_at < now() - p_ttl
      AND (p_tournament_id   IS NULL OR r.tournament_id = p_tournament_id)
      AND (p_registration_id IS NULL OR r.id            = p_registration_id)
      AND (p_user_id         IS NULL OR r.user_id       = p_user_id)
  ),
  stale AS (
    SELECT r.id
    FROM registrations r
    WHERE r.status = 'pending_payment'
      AND r.registered_at < now() - p_ttl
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
    FOR UPDATE SKIP LOCKED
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
-- REFUNDS AGAINST A SHARED PURCHASE
-- The CHIP purchase a registration was paid with is now on its checkout
-- attempt, and one purchase may have paid for several registrations. A refund
-- returns its own registration's money only: claim_refund_fire also hands back
-- the amount to refund, the purchase's total, and how much of that purchase
-- has already been refunded through other registrations, so the caller sends
-- a partial refund and can tell whether CHIP already holds this one.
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
  WHERE t.status = 'cancelled'
    AND rf.status = 'pending'
    AND rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND rf.last_fired_at IS NULL
    AND rf.requested_at <= now() - p_min_age
  ORDER BY rf.requested_at, rf.id
  LIMIT p_limit;
$$;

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
     OR v_refund.chip_refund_id IS NOT NULL
     OR v_refund.status = 'approved' THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF v_refund.status = 'rejected' THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'rejected');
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
         NULLIF(trim(concat_ws(' ', u.first_name, u.last_name)), ''),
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
  WHERE rf.status = 'pending'
    AND rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND refund_fire_due(rf.last_fired_at, p_min_age)
    AND (rf.last_fired_at IS NOT NULL OR rf.requested_at <= now() - p_min_age)
  ORDER BY rf.requested_at, rf.id;
$$;

-- =============================================
-- AUDIT HOOKS FOR checkout_attempts
-- audit_trigger_func scopes a checkout_attempts row to its tournament's
-- organization, as it does registrations. anonymise_user_audit_logs treats it
-- as a financial table: who changed an attempt stays on record after an
-- account is deleted, as it does for payments. Both bodies are otherwise
-- unchanged from 003_functions_triggers.sql.
-- =============================================
CREATE OR REPLACE FUNCTION audit_trigger_func()
RETURNS TRIGGER AS $$
DECLARE
  v_record_id  text;
  v_org_id     uuid;
  v_old        jsonb;
  v_new        jsonb;
  v_changed_by uuid;
  v_pk_col     text := COALESCE(TG_ARGV[0], 'id');
  v_claims     jsonb := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_headers    jsonb;
  v_actor      text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := row_to_json(OLD)::jsonb;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := row_to_json(NEW)::jsonb;
  END IF;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'registrations'
     AND (v_old - 'current_payment_id') = (v_new - 'current_payment_id') THEN
    RETURN NEW;
  END IF;

  v_record_id := COALESCE(v_new, v_old) ->> v_pk_col;

  v_old := redact_audit_snapshot(TG_TABLE_NAME, v_old);
  v_new := redact_audit_snapshot(TG_TABLE_NAME, v_new);

  IF TG_TABLE_NAME = 'organizations' THEN
    v_org_id := v_record_id::uuid;
  ELSIF TG_TABLE_NAME IN (
    'organization_memberships', 'tournaments', 'payments', 'payouts',
    'organization_bank_accounts', 'organization_documents', 'prize_awards',
    'organization_invitations'
  ) THEN
    v_org_id := (COALESCE(v_new, v_old) ->> 'organization_id')::uuid;
  ELSIF TG_TABLE_NAME IN ('registrations', 'prize_fundings', 'checkout_attempts') THEN
    SELECT t.organization_id INTO v_org_id
    FROM tournaments t
    WHERE t.id = (COALESCE(v_new, v_old) ->> 'tournament_id')::uuid;
  ELSIF TG_TABLE_NAME = 'refunds' THEN
    SELECT t.organization_id INTO v_org_id
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = (COALESCE(v_new, v_old) ->> 'registration_id')::uuid;
  END IF;

  IF v_claims ->> 'role' = 'service_role' THEN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  END IF;

  SELECT u.id INTO v_changed_by
  FROM public.users u
  WHERE u.auth_user_id = NULLIF(v_claims ->> 'sub', '')::uuid;

  IF v_changed_by IS NULL THEN
    v_actor := COALESCE(
      NULLIF(current_setting('app.audit_actor', true), ''),
      v_headers ->> 'x-audit-actor'
    );
    IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT u.id INTO v_changed_by FROM public.users u WHERE u.id = v_actor::uuid;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (table_name, record_id, action, changed_by, organization_id, context, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    v_record_id,
    TG_OP::audit_action,
    v_changed_by,
    v_org_id,
    left(COALESCE(
      NULLIF(current_setting('app.audit_context', true), ''),
      NULLIF(v_headers ->> 'x-audit-context', ''),
      'trigger'
    ), 100),
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'audit_trigger_func failed on % (%): % (SQLSTATE: %)', TG_TABLE_NAME, TG_OP, SQLERRM, SQLSTATE
      USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION anonymise_user_audit_logs(p_user_id uuid)
RETURNS TABLE (snapshots_anonymised integer, changed_by_cleared integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_keep_users           constant text[] := ARRAY[
    'id', 'is_verified', 'verified_at', 'terms_version', 'terms_accepted_at',
    'created_at', 'updated_at', 'deleted_at'
  ];
  c_keep_player_profiles constant text[] := ARRAY['user_id', 'created_at', 'updated_at'];
  -- The account number is already masked to its last 4 on the way in; the
  -- holder's name and the bank are what is left to strip.
  c_keep_player_bank     constant text[] := ARRAY[
    'id', 'user_id', 'status', 'is_active', 'verified_at', 'created_at', 'updated_at'
  ];
  -- The address is what identifies the invitee; token_hash is already masked
  -- and goes too.
  c_keep_invitations     constant text[] := ARRAY[
    'id', 'organization_id', 'role_id', 'status', 'invited_by', 'created_at',
    'expires_at', 'responded_at', 'responded_by'
  ];
  c_financial            constant text[] := ARRAY[
    'payments', 'refunds', 'payouts', 'registrations', 'prize_awards', 'prize_fundings',
    'checkout_attempts'
  ];
  v_bank_rows            integer;
  v_invitation_rows      integer;
  v_emails               text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users row, or set deleted_at, before anonymising its audit history.';
  END IF;

  -- Every address the account has had, while the users snapshots still say.
  SELECT array_agg(DISTINCT lower(e.email)) INTO v_emails
  FROM (
    SELECT a.old_data ->> 'email' AS email
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT a.new_data ->> 'email'
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT u.email FROM users u WHERE u.id = p_user_id
  ) e
  WHERE e.email IS NOT NULL AND e.email <> '[anonymised]';

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM (VALUES ('users', c_keep_users), ('player_profiles', c_keep_player_profiles)) AS k(table_name, keep)
  WHERE a.table_name = k.table_name
    AND a.record_id  = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS snapshots_anonymised = ROW_COUNT;

  -- A player bank account's audit rows are keyed by the account's own id, so
  -- they are found by the owner recorded inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_bank),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_bank)
  WHERE a.table_name = 'player_bank_accounts'
    AND COALESCE(a.new_data, a.old_data) ->> 'user_id' = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_player_bank)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_player_bank));
  GET DIAGNOSTICS v_bank_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_bank_rows;

  -- Invitations addressed to the user, found by address (the email never
  -- changes on an invitation row, so either snapshot carries it).
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_invitations),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_invitations)
  WHERE a.table_name = 'organization_invitations'
    AND lower(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_emails)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_invitations)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_invitations));
  GET DIAGNOSTICS v_invitation_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_invitation_rows;

  UPDATE audit_logs
  SET changed_by = NULL
  WHERE changed_by = p_user_id
    AND table_name <> ALL (c_financial);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION start_checkout(uuid, uuid, jsonb)                            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar)     FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION start_checkout(uuid, uuid, jsonb)                             TO service_role;
GRANT EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar)      TO service_role;
