-- =============================================================================
-- Refunding part of an entry fee (#1281, ADR 0046)
--
-- A refund had no amount: it was always the whole of the line it refunds, and a
-- line could have one refund. Now refunds.amount_cents says how much goes back,
-- and a line can have several refunds that together never exceed what was paid.
-- Everything that asked "does this line have a refund?" now asks "how much of
-- it is left?" (refundable_cents), so a player who got part of their fee back
-- is still refunded the rest when the tournament is cancelled.
--
-- trg_refunds_amount enforces it under the checkout's lock, so two refunds
-- queued at once can't exceed the payment. A refund queued without an amount is
-- for everything that is left, and is skipped when nothing is. That is also
-- what stops the same cancellation refunding a player twice, which was
-- uq_refunds_per_payment's job.
--
-- Commission. When part of a fee goes back, ours is worked out again on what
-- the player ends up paying, minimum included, and the difference goes back
-- with it (returned_commission). ledger.platform_fee_cents records that share
-- on each entry that moves a player's money, because it can no longer be read
-- off the payment. The payment itself keeps what was charged.
--
-- refund_part_of_fee is how a platform admin makes such a refund, for one
-- player or many.
-- =============================================================================

-- ---- the refund's own amount ------------------------------------------------

ALTER TABLE refunds DISABLE TRIGGER USER;

ALTER TABLE refunds
  ADD COLUMN amount_cents integer,
  ADD COLUMN note         text,
  ADD COLUMN created_by   uuid;

UPDATE refunds rf
SET amount_cents = p.gross_amount_cents
FROM payments p
WHERE p.id = rf.payment_id;

ALTER TABLE refunds ENABLE TRIGGER USER;

ALTER TABLE refunds
  ALTER COLUMN amount_cents SET NOT NULL,
  ADD CONSTRAINT chk_refunds_amount CHECK (amount_cents > 0),
  ADD CONSTRAINT chk_refunds_note
    CHECK (((reason = 'overcharged') = (note IS NOT NULL))
           AND ((note IS NULL) OR ((btrim(note) <> '') AND (char_length(note) <= 300)))),
  ADD CONSTRAINT refunds_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES users(id) ON DELETE SET NULL;

DROP INDEX uq_refunds_per_payment;
CREATE INDEX idx_refunds_payment ON refunds (payment_id);
CREATE INDEX idx_refunds_created_by ON refunds (created_by) WHERE created_by IS NOT NULL;

-- What is left of a paid line to refund: what was paid, less every refund of
-- it, sent or not. 0 for a line that wasn't paid. It says nothing about a
-- chargeback; is_payment_charged_back does.
CREATE FUNCTION refundable_cents(p_payment_id bigint)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT p.gross_amount_cents - COALESCE((
             SELECT SUM(rf.amount_cents) FROM refunds rf WHERE rf.payment_id = p.id
           ), 0)
    FROM payments p
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE p.id = p_payment_id
      AND c.status = 'paid'
  ), 0)::integer;
$$;

REVOKE EXECUTE ON FUNCTION refundable_cents(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refundable_cents(bigint) TO service_role;

-- trg_refunds_amount: fills in a missing amount with what is left of the line,
-- skipping the refund when nothing is, and refuses more than that. The checkout
-- is locked first, as trg_refunds_attach does after it, so refunds of one
-- checkout are checked one at a time.
CREATE FUNCTION check_refund_amount()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_checkout checkout_attempts;
  v_gross    integer;
  v_left     integer;
BEGIN
  SELECT c.* INTO v_checkout
  FROM payments p
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
  WHERE p.id = NEW.payment_id AND p.registration_id = NEW.registration_id
  FOR NO KEY UPDATE OF c;
  IF NOT FOUND THEN
    -- Not this registration's line: the foreign key refuses it.
    NEW.amount_cents := COALESCE(NEW.amount_cents, 1);
    RETURN NEW;
  END IF;

  SELECT p.gross_amount_cents,
         p.gross_amount_cents - COALESCE((
           SELECT SUM(rf.amount_cents) FROM refunds rf
           WHERE rf.payment_id = p.id AND rf.id IS DISTINCT FROM NEW.id
         ), 0)
  INTO v_gross, v_left
  FROM payments p WHERE p.id = NEW.payment_id;

  IF v_checkout.status <> 'paid' OR v_gross = 0 THEN
    RAISE EXCEPTION 'REFUND_LINE_NOT_PAID: line % is not a paid line with an amount', NEW.payment_id
      USING ERRCODE = '23514';
  END IF;

  IF NEW.amount_cents IS NULL THEN
    IF v_left <= 0 THEN
      RETURN NULL;
    END IF;
    NEW.amount_cents := v_left;
  ELSIF NEW.amount_cents > v_left THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT: % cents asked for, % left of line %', NEW.amount_cents, v_left, NEW.payment_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_refund_amount() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_refunds_amount
  BEFORE INSERT OR UPDATE OF amount_cents, payment_id ON refunds
  FOR EACH ROW EXECUTE FUNCTION check_refund_amount();

-- As in 523, but a line can have refunds in several checkout refunds.
CREATE OR REPLACE FUNCTION attach_checkout_refund()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_checkout_id uuid;
BEGIN
  SELECT c.id INTO v_checkout_id
  FROM payments p
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
  WHERE p.id = NEW.payment_id
  FOR NO KEY UPDATE OF c;

  SELECT cr.id INTO NEW.checkout_refund_id
  FROM checkout_refunds cr
  WHERE cr.checkout_attempt_id = v_checkout_id
    AND cr.last_fired_at IS NULL
    AND cr.failed_at IS NULL
    AND cr.processed_at IS NULL
    AND cr.chip_refund_id IS NULL
  ORDER BY cr.id
  LIMIT 1
  FOR UPDATE;

  IF NEW.checkout_refund_id IS NULL AND v_checkout_id IS NOT NULL THEN
    INSERT INTO checkout_refunds (checkout_attempt_id, created_at)
    VALUES (v_checkout_id, NEW.created_at)
    RETURNING id INTO NEW.checkout_refund_id;
  END IF;

  RETURN NEW;
END;
$$;

-- ---- the commission that goes back with it ----------------------------------

ALTER TABLE ledger ADD COLUMN platform_fee_cents integer;

ALTER TABLE ledger DISABLE TRIGGER USER;

UPDATE ledger l
SET platform_fee_cents = sign(l.amount_cents)::integer * p.platform_fee_cents
FROM payments p
WHERE p.id = l.payment_id
  AND l.type IN ('refund', 'chargeback', 'chargeback_reversal');

ALTER TABLE ledger ENABLE TRIGGER USER;

ALTER TABLE ledger ADD CONSTRAINT chk_ledger_platform_fee
  CHECK (((type IN ('refund', 'chargeback', 'chargeback_reversal')) = (platform_fee_cents IS NOT NULL))
         AND ((platform_fee_cents IS NULL)
              OR ((platform_fee_cents::bigint * amount_cents >= 0)
                  AND (abs(platform_fee_cents) <= abs(amount_cents)))));

-- How much of our commission goes back when p_amount_cents more of a line does:
-- what we still hold for it, less the commission on what the player ends up
-- paying. The minimum applies to that too, up to the amount itself, so the
-- organizer never pays us more than the player paid. Once all of it has gone
-- back, so has all the commission.
CREATE FUNCTION returned_commission(p_payment_id bigint, p_amount_cents integer)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_paid integer;
  v_fee  integer;
  v_rate numeric;
  v_min  integer;
  v_left integer;
BEGIN
  SELECT p.gross_amount_cents + COALESCE(SUM(l.amount_cents), 0),
         p.platform_fee_cents + COALESCE(SUM(l.platform_fee_cents), 0),
         d.commission_rate, d.commission_min_cents
  INTO v_paid, v_fee, v_rate, v_min
  FROM payments p
  LEFT JOIN tournament_details d ON d.tournament_id = p.tournament_id
  LEFT JOIN ledger l ON l.payment_id = p.id
  WHERE p.id = p_payment_id
  GROUP BY p.id, d.tournament_id;

  v_left := v_paid - p_amount_cents;
  IF v_left <= 0 THEN
    RETURN v_fee;
  END IF;
  RETURN v_fee - LEAST(
    v_fee,
    v_left,
    (SELECT a.platform_fee_cents FROM compute_registration_amounts(v_left, v_rate, v_min) a)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION returned_commission(bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION returned_commission(bigint, integer) TO service_role;

-- As in 477, with the commission and the organizer's share read off each entry.
CREATE OR REPLACE VIEW tournament_payout_summary
WITH (security_invoker = true) AS
WITH lines AS (
  SELECT p.tournament_id,
         SUM(p.gross_amount_cents) AS gross,
         SUM(p.platform_fee_cents) AS fee,
         SUM(p.net_amount_cents)   AS net
  FROM payments p
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE a.status = 'paid'
  GROUP BY p.tournament_id
),
movements AS (
  SELECT
    l.tournament_id,
    SUM(CASE WHEN l.type = 'refund' THEN -l.amount_cents ELSE 0 END)     AS refunded,
    SUM(CASE WHEN l.type = 'refund' THEN -l.platform_fee_cents ELSE 0 END) AS refunded_fee,
    SUM(CASE WHEN l.type = 'refund' THEN l.platform_fee_cents - l.amount_cents ELSE 0 END) AS net_refunded,
    SUM(CASE WHEN l.type IN ('chargeback', 'chargeback_reversal') THEN -l.amount_cents ELSE 0 END)
      AS charged_back,
    SUM(CASE WHEN l.type IN ('chargeback', 'chargeback_reversal') THEN -l.platform_fee_cents ELSE 0 END)
      AS charged_back_fee,
    SUM(CASE WHEN l.type IN ('chargeback', 'chargeback_reversal') THEN l.platform_fee_cents - l.amount_cents ELSE 0 END)
      AS net_charged_back,
    SUM(CASE WHEN l.type = 'payout' THEN -l.amount_cents ELSE 0 END)     AS payouts,
    SUM(CASE WHEN l.type = 'adjustment' THEN l.amount_cents ELSE 0 END)  AS adjustments
  FROM ledger l
  WHERE l.type <> 'gateway_fee'
  GROUP BY l.tournament_id
),
totals AS (
  SELECT
    t.id                                AS tournament_id,
    t.organization_id,
    COALESCE(ln.gross, 0)               AS total_registration_cents,
    COALESCE(ln.fee, 0)                 AS registration_fee_cents,
    COALESCE(ln.net, 0)                 AS net_registration_cents,
    COALESCE(m.refunded, 0)             AS total_refunded_cents,
    COALESCE(m.refunded_fee, 0)         AS refunded_fee_cents,
    COALESCE(m.net_refunded, 0)         AS net_refunded_cents,
    COALESCE(m.charged_back, 0)         AS total_charged_back_cents,
    COALESCE(m.charged_back_fee, 0)     AS charged_back_fee_cents,
    COALESCE(m.net_charged_back, 0)     AS net_charged_back_cents,
    COALESCE(m.payouts, 0)              AS total_payouts_cents,
    COALESCE(m.adjustments, 0)          AS total_adjustment_cents
  FROM tournaments t
  LEFT JOIN lines ln    ON ln.tournament_id = t.id
  LEFT JOIN movements m ON m.tournament_id = t.id
  WHERE ln.tournament_id IS NOT NULL OR m.tournament_id IS NOT NULL
)
SELECT
  tournament_id,
  organization_id,
  total_registration_cents,
  total_refunded_cents,
  total_payouts_cents,
  total_registration_cents - total_refunded_cents - total_charged_back_cents
    AS net_collected_cents,
  registration_fee_cents - refunded_fee_cents - charged_back_fee_cents
    AS effective_platform_fee_cents,
  net_registration_cents - net_refunded_cents - net_charged_back_cents
    AS net_revenue_cents,
  (net_registration_cents - net_refunded_cents - net_charged_back_cents)
    - total_payouts_cents + total_adjustment_cents AS net_payout_cents,
  total_charged_back_cents,
  total_adjustment_cents
FROM totals;

-- As in 523, plus: the entry is for the refund's amount.
CREATE OR REPLACE FUNCTION check_refund_booked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund_id          integer;
  v_checkout_refund_id integer;
  v_wrong              integer;
BEGIN
  IF TG_TABLE_NAME = 'ledger' THEN
    IF NEW.type <> 'refund' THEN
      RETURN NULL;
    END IF;
    v_refund_id := NEW.refund_id;
  ELSIF TG_TABLE_NAME = 'checkout_refunds' THEN
    v_checkout_refund_id := NEW.id;
  ELSE
    v_refund_id := NEW.id;
  END IF;

  SELECT rf.id INTO v_wrong
  FROM refunds rf
  JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
  LEFT JOIN ledger l ON l.type = 'refund' AND l.refund_id = rf.id
  WHERE (rf.id = v_refund_id OR rf.checkout_refund_id = v_checkout_refund_id)
    AND ((cr.processed_at IS NOT NULL) <> (l.id IS NOT NULL)
         OR (l.id IS NOT NULL
             AND (l.payment_id <> rf.payment_id OR l.created_at <> cr.processed_at
                  OR l.amount_cents <> -rf.amount_cents)))
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'REFUND_NOT_BOOKED: refund % must be processed exactly when a refund entry for its line is booked at processed_at', v_wrong
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

-- ---- sending and settling ---------------------------------------------------
-- As in 523, for the refunds' own amounts.

CREATE OR REPLACE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  checkout_refund_id integer,
  tournament_id      uuid,
  created_at         timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cr.id, t.id, cr.created_at
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
   AND a.status = 'paid'
   AND a.chip_purchase_id IS NOT NULL
  JOIN tournaments t ON t.id = a.tournament_id
  WHERE cr.processed_at IS NULL
    AND cr.chip_refund_id IS NULL
    AND cr.last_fired_at IS NULL
    AND cr.created_at <= now() - p_min_age
    AND EXISTS (
      SELECT 1 FROM refunds rf
      WHERE rf.checkout_refund_id = cr.id
        AND (t.status = 'cancelled' OR rf.reason IN ('tournament_rescheduled', 'duplicate_payment', 'overcharged'))
        AND NOT is_payment_charged_back(rf.payment_id)
    )
  ORDER BY cr.created_at, cr.id
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION claim_refund_fire(
  p_checkout_refund_id integer,
  p_min_age            interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund       checkout_refunds;
  v_attempt      checkout_attempts;
  v_amount       integer;
  v_charged_back integer[];
  v_parked_id    integer;
  v_refunded     integer;
BEGIN
  SELECT * INTO v_refund FROM checkout_refunds WHERE id = p_checkout_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_refund.processed_at IS NOT NULL OR v_refund.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_refund.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT SUM(rf.amount_cents) FILTER (WHERE NOT x.charged_back),
         array_agg(rf.id) FILTER (WHERE x.charged_back)
  INTO v_amount, v_charged_back
  FROM refunds rf
  CROSS JOIN LATERAL (SELECT is_payment_charged_back(rf.payment_id) AS charged_back) x
  WHERE rf.checkout_refund_id = v_refund.id;

  IF v_amount IS NULL THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', CASE WHEN v_charged_back IS NULL THEN 'not_found' ELSE 'charged_back' END
    );
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE id = v_refund.checkout_attempt_id;
  IF v_attempt.status IS DISTINCT FROM 'paid' OR v_attempt.chip_purchase_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  IF v_charged_back IS NOT NULL THEN
    INSERT INTO checkout_refunds (checkout_attempt_id, created_at)
    VALUES (v_refund.checkout_attempt_id, v_refund.created_at)
    RETURNING id INTO v_parked_id;
    UPDATE refunds SET checkout_refund_id = v_parked_id WHERE id = ANY (v_charged_back);
  END IF;

  SELECT COALESCE(-SUM(l.amount_cents), 0)::integer INTO v_refunded
  FROM ledger l
  JOIN payments p ON p.id = l.payment_id
  WHERE l.type = 'refund'
    AND p.checkout_attempt_id = v_attempt.id;

  UPDATE checkout_refunds SET last_fired_at = now() WHERE id = v_refund.id;

  RETURN jsonb_build_object(
    'claimed',                   true,
    'original_chip_purchase_id', v_attempt.chip_purchase_id,
    'refund_amount_cents',       v_amount,
    'purchase_total_cents',      v_attempt.total_gross_cents,
    'already_refunded_cents',    v_refunded
  );
END;
$$;

CREATE OR REPLACE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  checkout_refund_id        integer,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  player_names              text[],
  amount_cents              integer,
  created_at                timestamptz,
  last_fired_at             timestamptz,
  failed_at                 timestamptz,
  original_chip_purchase_id varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cr.id, t.id, t.name,
         NULLIF(btrim(concat_ws(' ', pl.first_name, pl.last_name)), ''),
         u.email,
         owed.player_names, owed.amount_cents, cr.created_at, cr.last_fired_at, cr.failed_at,
         CASE WHEN a.status = 'paid' THEN a.chip_purchase_id END
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
  JOIN tournaments t       ON t.id = a.tournament_id
  CROSS JOIN LATERAL (
    SELECT array_agg(COALESCE(NULLIF(btrim(concat_ws(' ', rp.first_name, rp.last_name)), ''), 'Unknown player')
                     ORDER BY rf.payment_id, rf.id) AS player_names,
           SUM(rf.amount_cents)::integer AS amount_cents
    FROM refunds rf
    JOIN registrations r  ON r.id = rf.registration_id
    LEFT JOIN players rp  ON rp.id = r.player_id
    WHERE rf.checkout_refund_id = cr.id
      AND NOT is_payment_charged_back(rf.payment_id)
  ) owed
  LEFT JOIN users u        ON u.id = a.payer_user_id
  LEFT JOIN players pl     ON pl.user_id = a.payer_user_id
  WHERE cr.processed_at IS NULL
    AND cr.chip_refund_id IS NULL
    AND refund_fire_due(cr.last_fired_at, p_min_age)
    AND (cr.last_fired_at IS NOT NULL OR cr.created_at <= now() - p_min_age)
    AND owed.amount_cents IS NOT NULL
  ORDER BY cr.created_at, cr.id;
$$;

-- One entry at a time: a line can have two refunds in one checkout refund, and
-- the second one's commission depends on the first.
CREATE OR REPLACE FUNCTION settle_refund(
  p_checkout_refund_id integer,
  p_chip_refund_id     varchar(255),
  p_paid               boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund checkout_refunds;
  v_now    timestamptz := now();
  v_line   refunds;
BEGIN
  SELECT * INTO v_refund FROM checkout_refunds WHERE id = p_checkout_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout refund % not found', p_checkout_refund_id USING ERRCODE = 'P0002';
  END IF;

  IF v_refund.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'checkout_refund_id', v_refund.id,
      'already_processed',  true,
      'settled',            true,
      'newly_settled',      false,
      'newly_failed',       false
    );
  END IF;

  IF p_paid THEN
    FOR v_line IN SELECT * FROM refunds WHERE checkout_refund_id = v_refund.id ORDER BY id LOOP
      INSERT INTO ledger (type, amount_cents, platform_fee_cents, currency, tournament_id, organization_id, payment_id, refund_id, created_at)
      SELECT 'refund', -v_line.amount_cents, -returned_commission(p.id, v_line.amount_cents),
             c.currency, p.tournament_id, t.organization_id, p.id, v_line.id, v_now
      FROM payments p
      JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
      JOIN tournaments t       ON t.id = p.tournament_id
      WHERE p.id = v_line.payment_id;
    END LOOP;

    UPDATE checkout_refunds
    SET chip_refund_id = p_chip_refund_id,
        processed_at   = v_now
    WHERE id = v_refund.id;
  ELSE
    UPDATE checkout_refunds
    SET chip_refund_id = COALESCE(p_chip_refund_id, chip_refund_id),
        failed_at      = COALESCE(failed_at, v_now)
    WHERE id = v_refund.id;
  END IF;

  RETURN jsonb_build_object(
    'checkout_refund_id', v_refund.id,
    'already_processed',  false,
    'settled',            p_paid,
    'newly_settled',      p_paid,
    'newly_failed',       NOT p_paid AND v_refund.failed_at IS NULL
  );
END;
$$;

-- As in 523, for what is left of each line. Part of a fee is recorded when the
-- checkout has one paying player; with several, CHIP doesn't say whose it was.
CREATE OR REPLACE FUNCTION record_out_of_band_refund(
  p_chip_purchase_id varchar(255),
  p_chip_refund_id   varchar(255),
  p_amount_cents     integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_targets    bigint[];
  v_all        bigint[];
  v_one        bigint;
  v_remaining  bigint;
  v_refund_id  integer;
  v_parent_id  integer;
  v_refund_ids integer[] := '{}';
  v_regs       uuid[] := '{}';
  v_line       payments;
  v_partial    boolean := false;
BEGIN
  IF p_chip_refund_id IS NULL OR btrim(p_chip_refund_id) = '' THEN
    RAISE EXCEPTION 'a CHIP refund id is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM checkout_refunds WHERE chip_refund_id = p_chip_refund_id) THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded', 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, refundable_cents(p.id) AS left_cents
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND refundable_cents(p.id) > 0
    )
    SELECT COALESCE(SUM(l.left_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.left_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
    FROM lines l;
  END IF;

  IF p_amount_cents IS NOT NULL AND v_remaining > 0 AND p_amount_cents = v_remaining THEN
    v_targets := v_all;
  ELSIF v_one IS NOT NULL THEN
    v_targets := ARRAY[v_one];
  ELSIF p_amount_cents > 0 AND p_amount_cents < v_remaining
        AND (SELECT count(*) FROM payments
             WHERE checkout_attempt_id = v_attempt.id AND gross_amount_cents > 0) = 1 THEN
    v_targets := v_all;
    v_partial := true;
  END IF;

  IF v_targets IS NULL THEN
    RETURN jsonb_build_object(
      'recorded',         false,
      'reason',           'unmatched',
      'tournament_id',    v_attempt.tournament_id,
      'refundable_cents', COALESCE(v_remaining, 0)
    );
  END IF;

  INSERT INTO checkout_refunds (checkout_attempt_id) VALUES (v_attempt.id) RETURNING id INTO v_parent_id;

  FOR v_line IN SELECT * FROM payments WHERE id = ANY (v_targets) ORDER BY id LOOP
    INSERT INTO refunds (registration_id, payment_id, amount_cents, reason, checkout_refund_id)
    VALUES (v_line.registration_id, v_line.id, CASE WHEN v_partial THEN p_amount_cents END, 'chip_dashboard', v_parent_id)
    RETURNING id INTO v_refund_id;

    v_refund_ids := v_refund_ids || v_refund_id;
    v_regs := v_regs || v_line.registration_id;
  END LOOP;

  PERFORM settle_refund(v_parent_id, p_chip_refund_id, true);

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_regs),
    'amount_cents',     p_amount_cents
  );
END;
$$;

-- ---- refunding what is left -------------------------------------------------

-- As in 523.
CREATE OR REPLACE FUNCTION review_tournament_cancellation(
  p_request_id  integer,
  p_reviewer_id uuid,
  p_action      text,
  p_review_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request     tournament_cancellation_requests;
  v_new_status  approval_status;
  v_reviewed_at timestamptz := now();
  v_note        text := NULLIF(btrim(p_review_note), '');
  v_paid_out    bigint;
  v_refunds_due bigint;
  v_held        bigint;
  v_started     boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'a review note is required to reject' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_global_permission(p_reviewer_id, 'platform.tournament_cancellation.review');

  SELECT * INTO v_request
  FROM tournament_cancellation_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cancellation request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'cancellation request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    SELECT (start_date::timestamp AT TIME ZONE timezone) <= v_reviewed_at INTO v_started
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;
    IF v_started THEN
      RAISE EXCEPTION 'CANCELLATION_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM payouts po
      WHERE po.tournament_id = v_request.tournament_id AND po.status = 'processing'
    ) THEN
      RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(-SUM(l.amount_cents), 0) INTO v_paid_out
    FROM ledger l
    WHERE l.tournament_id = v_request.tournament_id
      AND l.type = 'payout';

    IF v_paid_out > 0 THEN
      SELECT COALESCE(SUM(refundable_cents(p.id)), 0) INTO v_refunds_due
      FROM registrations r
      JOIN payments p          ON p.id = r.current_payment_id
      JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
      WHERE r.tournament_id = v_request.tournament_id
        AND r.status = 'confirmed'
        AND c.status = 'paid'
        AND NOT is_payment_charged_back(p.id);

      -- A refund already waiting is still owed from the same money. One can
      -- wait after a payout when a dispute closed as lost is reversed.
      SELECT v_refunds_due + COALESCE(SUM(f.amount_cents), 0) INTO v_refunds_due
      FROM refunds f
      JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
      JOIN payments p ON p.id = f.payment_id
      WHERE p.tournament_id = v_request.tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(p.id);

      SELECT COALESCE(SUM(l.amount_cents), 0) INTO v_held
      FROM ledger l
      WHERE l.tournament_id = v_request.tournament_id
        AND l.type <> 'gateway_fee';

      IF v_refunds_due > v_held THEN
        RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: % cents paid out, % cents short of the refunds',
          v_paid_out, v_refunds_due - v_held
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  v_new_status := CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  UPDATE tournament_cancellation_requests
  SET status      = v_new_status,
      reviewed_by = p_reviewer_id,
      reviewed_at = v_reviewed_at,
      review_note = v_note
  WHERE id = p_request_id;

  IF p_action = 'approve' THEN
    UPDATE tournaments
    SET status = 'cancelled'
    WHERE id = v_request.tournament_id;

    INSERT INTO refunds (registration_id, payment_id, reason, created_at)
    SELECT r.id, p.id, 'tournament_cancelled', v_reviewed_at
    FROM registrations r
    JOIN payments p          ON p.id = r.current_payment_id
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE r.tournament_id = v_request.tournament_id
      AND r.status = 'confirmed'
      AND c.status = 'paid'
      AND refundable_cents(p.id) > 0
      AND NOT is_payment_charged_back(p.id);
  END IF;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', v_new_status,
    'reviewed_at', v_reviewed_at
  );
END;
$$;

-- As in 473.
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

  SELECT COALESCE(array_agg(registration_id ORDER BY id), ARRAY[]::uuid[])
  INTO v_registrations
  FROM payments
  WHERE checkout_attempt_id = p_checkout_attempt_id;

  IF p_paid THEN
    IF v_attempt.status <> 'paid' THEN
      IF p_amount_cents IS NOT NULL AND p_amount_cents <> v_attempt.total_gross_cents THEN
        v_amount_mismatch := true;
      ELSE
        UPDATE checkout_attempts
        SET status         = 'paid',
            paid_at        = now(),
            payment_method = COALESCE(p_payment_method, payment_method)
        WHERE id = p_checkout_attempt_id;

        IF v_attempt.total_gross_cents > 0 THEN
          INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, checkout_attempt_id)
          VALUES ('checkout', v_attempt.total_gross_cents, v_attempt.currency,
                  v_tournament.id, v_tournament.organization_id, p_checkout_attempt_id);
        END IF;

        FOR v_line IN
          SELECT * FROM payments
          WHERE checkout_attempt_id = p_checkout_attempt_id
          ORDER BY id
        LOOP
          UPDATE registrations
          SET status              = 'confirmed',
              confirmed_at        = now(),
              current_payment_id  = v_line.id,
              cancelled_at        = NULL,
              cancellation_reason = NULL
          WHERE id = v_line.registration_id
            AND status IN ('pending_payment', 'cancelled');
          IF FOUND THEN
            v_newly := v_newly || v_line.registration_id;
          ELSE
            -- Already confirmed (or withdrawn) on another line: this money came in twice.
            v_duplicates := v_duplicates || v_line.registration_id;
          END IF;
        END LOOP;

        INSERT INTO refunds (registration_id, payment_id, reason)
        SELECT p.registration_id, p.id, 'duplicate_payment'
        FROM payments p
        WHERE p.checkout_attempt_id = p_checkout_attempt_id
          AND p.registration_id = ANY (v_duplicates)
          AND p.gross_amount_cents > 0;

        IF v_tournament.status = 'cancelled' AND cardinality(v_newly) > 0 THEN
          WITH queued AS (
            INSERT INTO refunds (registration_id, payment_id, reason)
            SELECT p.registration_id, p.id, 'tournament_cancelled'
            FROM payments p
            WHERE p.checkout_attempt_id = p_checkout_attempt_id
              AND p.registration_id = ANY (v_newly)
              AND p.gross_amount_cents > 0
            RETURNING registration_id
          )
          SELECT COALESCE(array_agg(registration_id), ARRAY[]::uuid[]) INTO v_refunded FROM queued;
        END IF;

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
              INSERT INTO tournament_reschedule_responses (request_id, registration_id)
              SELECT v_reschedule.id, r FROM unnest(v_newly) AS r
              ON CONFLICT DO NOTHING
              RETURNING registration_id
            )
            SELECT COALESCE(array_agg(registration_id), ARRAY[]::uuid[]) INTO v_choices FROM opened;
          END IF;
        END IF;
      END IF;
    END IF;
  ELSIF v_attempt.status = 'pending' THEN
    UPDATE checkout_attempts SET status = 'failed' WHERE id = p_checkout_attempt_id;

    UPDATE registrations r
    SET status              = 'cancelled',
        cancelled_at        = now(),
        cancellation_reason = 'payment_failed'
    FROM payments p
    WHERE p.checkout_attempt_id = p_checkout_attempt_id
      AND r.id = p.registration_id
      AND r.current_payment_id = p.id
      AND r.status = 'pending_payment';
  END IF;

  RETURN jsonb_build_object(
    'checkout_attempt_id',        p_checkout_attempt_id,
    'registration_ids',           to_jsonb(v_registrations),
    'already_processed',          v_attempt.status = 'paid',
    'amount_mismatch',            v_amount_mismatch,
    'newly_confirmed',            to_jsonb(v_newly),
    'refund_queued',              to_jsonb(v_refunded),
    'reschedule_request_id',      CASE WHEN cardinality(v_choices) > 0 THEN v_reschedule.id END,
    'reschedule_choice_opened',   to_jsonb(v_choices),
    'duplicate_payment',          cardinality(v_duplicates) > 0,
    'duplicate_registration_ids', to_jsonb(v_duplicates)
  );
END;
$$;

-- As in 528.
CREATE OR REPLACE FUNCTION choose_reschedule_options(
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
    AND refundable_cents(p.id) > 0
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
    SELECT r.id AS registration_id, p.id AS payment_id
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
    WHERE r.id = ANY (v_choosable)
    ORDER BY p.id
  LOOP
    v_refund_id := NULL;

    IF v_entry.registration_id = ANY (v_refunds) THEN
      INSERT INTO refunds (registration_id, payment_id, reason, created_at)
      VALUES (v_entry.registration_id, v_entry.payment_id, 'tournament_rescheduled', v_now)
      RETURNING id, v_total + amount_cents INTO v_refund_id, v_total;

      UPDATE registrations
      SET status       = 'withdrawn',
          cancelled_at = v_now
      WHERE id = v_entry.registration_id;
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

-- As in 528, plus what is left to refund of each fee.
DROP FUNCTION list_my_reschedule_choices();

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
  refundable_cents    integer,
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
           refundable_cents(p.id) AS refundable_cents,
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
         e.registration_id, e.first_name, e.last_name, e.gross_amount_cents, e.refundable_cents,
         e.is_charged_back
  FROM entries e
  WHERE NOT EXISTS (
          SELECT 1 FROM entries a
          WHERE a.checkout_attempt_id = e.checkout_attempt_id AND a.choice IS NOT NULL
        )
    AND EXISTS (
          SELECT 1 FROM entries o
          WHERE o.checkout_attempt_id = e.checkout_attempt_id
            AND o.refundable_cents > 0
            AND NOT o.is_charged_back
        )
  ORDER BY e.choice_deadline, e.checkout_attempt_id, e.payment_id;
$$;

REVOKE EXECUTE ON FUNCTION list_my_reschedule_choices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION list_my_reschedule_choices() TO authenticated, service_role;

-- As in 523.
CREATE OR REPLACE FUNCTION early_payout_cap(
  p_tournament_id      uuid,
  p_exclude_request_id integer DEFAULT NULL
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
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  -- Mirrors EARLY_PAYOUT_MAX_PCT in src/services/payouts/constants.ts.
  c_max_pct CONSTANT integer := 50;
BEGIN
  RETURN QUERY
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
      COALESCE((
        SELECT SUM(rf.amount_cents)
        FROM refunds rf
        JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
        JOIN payments p ON p.id = rf.payment_id
        WHERE p.tournament_id = p_tournament_id
          AND cr.processed_at IS NULL
          AND NOT is_payment_charged_back(p.id)
      ), 0)::bigint AS live_refunds,
      COALESCE((
        SELECT SUM(COALESCE((
                 SELECT -SUM(l.amount_cents)
                 FROM payouts po
                 JOIN ledger l ON l.payout_id = po.id AND l.type = 'payout'
                 WHERE po.early_payout_request_id = r.id AND po.status = 'paid'
               ), r.amount_cents))
        FROM early_payout_requests r
        WHERE r.tournament_id = p_tournament_id
          AND r.status IN ('pending', 'approved')
          AND r.id IS DISTINCT FROM p_exclude_request_id
      ), 0)::bigint AS committed,
      available_payout_cents(p_tournament_id, NULL, p_exclude_request_id) AS available
  )
  SELECT
    f.net_revenue,
    f.paid_payouts,
    f.live_refunds,
    c_max_pct,
    GREATEST(0, FLOOR(f.net_revenue * c_max_pct / 100.0))::bigint,
    f.committed,
    f.available,
    GREATEST(0, LEAST(f.available::bigint, FLOOR(f.net_revenue * c_max_pct / 100.0)::bigint - f.committed))::integer
  FROM figures f;
END;
$$;

-- ---- chargebacks ------------------------------------------------------------
-- As in 523, 473 and 473. A line is charged back for what we still hold of it:
-- what was paid, less the refunds that have gone out or are on their way.

CREATE OR REPLACE FUNCTION record_chargeback(
  p_chip_payment_id  varchar(255),
  p_chip_purchase_id varchar(255),
  p_amount_cents     integer,
  p_payment_method   varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_org_id     uuid;
  v_existing   integer;
  v_cb_id      integer;
  v_remaining  bigint;
  v_all        bigint[];
  v_one        bigint;
  v_targets    bigint[];
  v_left       jsonb;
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
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  SELECT id INTO v_existing FROM chargebacks WHERE chip_payment_id = p_chip_payment_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_existing, 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  INSERT INTO chargebacks (
    chip_payment_id, chip_purchase_id, tournament_id, checkout_attempt_id, amount_cents, payment_method
  ) VALUES (
    p_chip_payment_id, p_chip_purchase_id, v_attempt.tournament_id, v_attempt.id, p_amount_cents, p_payment_method
  ) RETURNING id INTO v_cb_id;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, held.left_cents
      FROM payments p
      CROSS JOIN LATERAL (
        SELECT p.gross_amount_cents - COALESCE(SUM(rf.amount_cents), 0)::integer AS left_cents
        FROM refunds rf
        JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
        WHERE rf.payment_id = p.id
          AND (cr.processed_at IS NOT NULL
               OR cr.chip_refund_id IS NOT NULL
               OR (cr.last_fired_at IS NOT NULL
                   AND (cr.failed_at IS NULL OR cr.failed_at < cr.last_fired_at)))
      ) held
      WHERE p.checkout_attempt_id = v_attempt.id
        AND held.left_cents > 0
        AND NOT EXISTS (
          SELECT 1 FROM ledger c
          WHERE c.type = 'chargeback'
            AND c.payment_id = p.id
            AND NOT EXISTS (
              SELECT 1 FROM ledger rv
              WHERE rv.type = 'chargeback_reversal'
                AND rv.chargeback_id = c.chargeback_id
                AND rv.payment_id = c.payment_id
            )
        )
    )
    SELECT COALESCE(SUM(l.left_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.left_cents = p_amount_cents))[1],
           jsonb_object_agg(l.id, l.left_cents)
    INTO v_remaining, v_all, v_one, v_left
    FROM lines l;

    IF v_remaining > 0 AND p_amount_cents = v_remaining THEN
      v_targets := v_all;
    ELSIF v_one IS NOT NULL THEN
      v_targets := ARRAY[v_one];
    END IF;

    IF v_targets IS NOT NULL THEN
      INSERT INTO ledger (type, amount_cents, platform_fee_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
      SELECT 'chargeback', -held.left_cents, -returned_commission(p.id, held.left_cents), v_attempt.currency,
             v_attempt.tournament_id, v_org_id, p.id, v_cb_id
      FROM payments p
      CROSS JOIN LATERAL (SELECT (v_left->>(p.id::text))::integer AS left_cents) held
      WHERE p.id = ANY (v_targets)
      ORDER BY p.id;

      SELECT COALESCE(-SUM(l.amount_cents), 0), COALESCE(SUM(l.platform_fee_cents - l.amount_cents), 0),
             array_agg(p.registration_id ORDER BY p.id)
      INTO v_booked, v_loss, v_regs
      FROM ledger l
      JOIN payments p ON p.id = l.payment_id
      WHERE l.chargeback_id = v_cb_id AND l.type = 'chargeback';
    END IF;
  END IF;

  SELECT GREATEST(0, -COALESCE(SUM(s.net_payout_cents), 0))::integer INTO v_shortfall
  FROM tournament_payout_summary s
  WHERE s.tournament_id = v_attempt.tournament_id;

  RETURN jsonb_build_object(
    'recorded',             true,
    'chargeback_id',        v_cb_id,
    'tournament_id',        v_attempt.tournament_id,
    'booked_cents',         v_booked,
    'organizer_loss_cents', v_loss,
    'registration_ids',     to_jsonb(COALESCE(v_regs, '{}')),
    'shortfall_cents',      COALESCE(v_shortfall, 0)
  );
END;
$$;

CREATE OR REPLACE FUNCTION record_chargeback_reversal(
  p_chip_payment_id  varchar(255),
  p_chip_purchase_id varchar(255)
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id       integer;
  v_cb       chargebacks;
  v_restored integer;
  v_by_hand  integer;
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
    INSERT INTO ledger (type, amount_cents, platform_fee_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
    SELECT 'chargeback_reversal', -c.amount_cents, -c.platform_fee_cents, c.currency, c.tournament_id, c.organization_id,
           c.payment_id, c.chargeback_id
    FROM ledger c
    WHERE c.type = 'chargeback' AND c.chargeback_id = v_cb.id
    ORDER BY c.id
    ON CONFLICT DO NOTHING
    RETURNING amount_cents
  )
  SELECT COALESCE(SUM(amount_cents), 0)::integer INTO v_restored FROM restored;

  SELECT COALESCE(SUM(refundable_cents(p.id)), 0)::integer INTO v_by_hand
  FROM ledger l
  JOIN payments p      ON p.id = l.payment_id
  JOIN registrations r ON r.current_payment_id = p.id AND r.status = 'confirmed'
  JOIN tournaments t   ON t.id = r.tournament_id AND t.status = 'cancelled'
  WHERE l.type = 'chargeback_reversal'
    AND l.chargeback_id = v_cb.id;

  RETURN jsonb_build_object(
    'recorded',       true,
    'chargeback_id',  v_cb.id,
    'tournament_id',  v_cb.tournament_id,
    'restored_cents', v_restored,
    'refund_by_hand_cents', v_by_hand
  );
END;
$$;

CREATE OR REPLACE FUNCTION list_chargebacks(p_tournament_id uuid DEFAULT NULL)
RETURNS TABLE (
  id                   integer,
  status               chargeback_status,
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
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT
    cb.id,
    cb.status,
    cb.tournament_id,
    t.name::text,
    o.name::text,
    NULLIF(concat_ws(' ', payer.first_name, payer.last_name), ''),
    COALESCE((
      SELECT array_agg(concat_ws(' ', pl.first_name, pl.last_name) ORDER BY l.id)
      FROM ledger l
      JOIN payments p      ON p.id = l.payment_id
      JOIN registrations r ON r.id = p.registration_id
      JOIN players pl      ON pl.id = r.player_id
      WHERE l.chargeback_id = cb.id AND l.type = 'chargeback'
    ), '{}'),
    cb.amount_cents,
    COALESCE((
      SELECT -SUM(l.amount_cents) FROM ledger l
      WHERE l.chargeback_id = cb.id AND l.type IN ('chargeback', 'chargeback_reversal')
    ), 0)::integer,
    COALESCE((
      SELECT SUM(l.platform_fee_cents - l.amount_cents)
      FROM ledger l
      WHERE l.chargeback_id = cb.id AND l.type IN ('chargeback', 'chargeback_reversal')
    ), 0)::integer,
    cb.payment_method::text,
    cb.opened_at,
    cb.resolved_at,
    GREATEST(0, -COALESCE((
      SELECT SUM(s.net_payout_cents) FROM tournament_payout_summary s
      WHERE s.tournament_id = cb.tournament_id
    ), 0))::integer
  FROM chargebacks cb
  JOIN tournaments t ON t.id = cb.tournament_id
  LEFT JOIN organizations o ON o.id = t.organization_id
  LEFT JOIN checkout_attempts a ON a.id = cb.checkout_attempt_id
  LEFT JOIN players payer ON payer.user_id = a.payer_user_id
  WHERE p_tournament_id IS NULL OR cb.tournament_id = p_tournament_id
  ORDER BY cb.status = 'open' DESC, cb.opened_at DESC, cb.id;
END;
$$;

-- ---- the refund email -------------------------------------------------------
-- As in 529, for overcharged refunds too.

CREATE OR REPLACE FUNCTION refund_summary_lines()
RETURNS TABLE (
  payer_user_id      uuid,
  tournament_id      uuid,
  checkout_refund_id integer,
  refund_id          integer,
  outcome            refund_outcome,
  is_told            boolean,
  finished_at        timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.payer_user_id, a.tournament_id, cr.id, rf.id, now_at.outcome,
         EXISTS (
           SELECT 1 FROM refund_notices n
           WHERE n.checkout_refund_id = cr.id AND n.outcome = now_at.outcome
         ),
         COALESCE(cr.processed_at, cr.failed_at)
  FROM checkout_refunds cr
  CROSS JOIN LATERAL (
    SELECT CASE WHEN cr.processed_at IS NOT NULL THEN 'completed'
                WHEN cr.failed_at    IS NOT NULL THEN 'failed'
                ELSE 'processing' END::refund_outcome AS outcome
  ) now_at
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
  JOIN refunds rf          ON rf.checkout_refund_id = cr.id
  WHERE NOT EXISTS (
      SELECT 1 FROM refund_notices n
      WHERE n.checkout_refund_id = cr.id AND n.outcome = 'completed'
    )
    AND a.payer_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM refunds x
      WHERE x.checkout_refund_id = cr.id
        AND x.reason IN ('tournament_cancelled', 'tournament_rescheduled', 'overcharged')
    )
    AND (cr.processed_at IS NOT NULL OR NOT is_payment_charged_back(rf.payment_id));
$$;

-- ---- making a partial refund ------------------------------------------------

INSERT INTO permissions (key) VALUES ('platform.refund.create');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r, permissions p
WHERE r.name = 'platform_admin' AND p.key = 'platform.refund.create';

-- A platform admin gives p_amount_cents back to each of these players, who keep
-- their places. All of them or none. The refund sweep sends the refunds, like
-- any other.
--   * One already waiting to be sent has to finish first, so pressing the button
--     twice can't refund a player twice.
--   * Refused while a payout is being sent. Once one has gone out, the
--     organizer's balance has to cover their share of every refund still owed;
--     if it doesn't, they pay back what is missing first
--     (record_payout_adjustment), as for a cancellation.
-- Errors: P0002 not found; 22023 bad input; P0001 with a sentinel:
--   REFUND_FORBIDDEN
--   REFUND_NOT_ALLOWED: <tournament_not_published | player_not_paid | charged_back>
--   REFUND_ALREADY_QUEUED
--   REFUND_EXCEEDS_PAYMENT: <the least any of them has left, in cents>
--   REFUND_BLOCKED_BY_PAYOUT: sending
--   REFUND_BLOCKED_BY_PAYOUT: <cents missing>
CREATE FUNCTION refund_part_of_fee(
  p_tournament_id    uuid,
  p_registration_ids uuid[],
  p_amount_cents     integer,
  p_note             text,
  p_admin_id         uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status   tournament_status;
  v_ids      uuid[];
  v_payments bigint[];
  v_least    integer;
  v_owed     bigint;
  v_balance  bigint;
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.refund.create', 'REFUND_FORBIDDEN');
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'the refund must be a positive amount, got %', p_amount_cents USING ERRCODE = '22023';
  END IF;
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION 'a reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_registration_ids) x WHERE x IS NOT NULL;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'at least one player is required' USING ERRCODE = '22023';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'published' THEN
    RAISE EXCEPTION 'REFUND_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM payouts WHERE tournament_id = p_tournament_id AND status = 'processing') THEN
    RAISE EXCEPTION 'REFUND_BLOCKED_BY_PAYOUT: sending' USING ERRCODE = 'P0001';
  END IF;

  SELECT array_agg(p.id ORDER BY p.id), min(refundable_cents(p.id)) INTO v_payments, v_least
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id AND p.gross_amount_cents > 0
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id AND c.status = 'paid'
  WHERE r.id = ANY (v_ids)
    AND r.tournament_id = p_tournament_id
    AND r.status = 'confirmed';
  IF COALESCE(cardinality(v_payments), 0) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'REFUND_NOT_ALLOWED: player_not_paid' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_payments) x WHERE is_payment_charged_back(x)) THEN
    RAISE EXCEPTION 'REFUND_NOT_ALLOWED: charged_back' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM refunds rf
    JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
    WHERE rf.payment_id = ANY (v_payments)
      AND cr.processed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'REFUND_ALREADY_QUEUED' USING ERRCODE = 'P0001';
  END IF;
  IF v_least < p_amount_cents THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT: %', v_least USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO refunds (registration_id, payment_id, amount_cents, reason, note, created_by)
  SELECT p.registration_id, p.id, p_amount_cents, 'overcharged', btrim(p_note), p_admin_id
  FROM payments p
  WHERE p.id = ANY (v_payments)
  ORDER BY p.id;

  IF EXISTS (SELECT 1 FROM ledger WHERE tournament_id = p_tournament_id AND type = 'payout') THEN
    SELECT COALESCE(SUM(o.owed - returned_commission(o.payment_id, o.owed)), 0) INTO v_owed
    FROM (
      SELECT rf.payment_id, SUM(rf.amount_cents)::integer AS owed
      FROM refunds rf
      JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
      JOIN payments p          ON p.id = rf.payment_id
      WHERE p.tournament_id = p_tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(rf.payment_id)
      GROUP BY rf.payment_id
    ) o;
    SELECT COALESCE(SUM(s.net_payout_cents), 0) INTO v_balance
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id;
    IF v_owed > v_balance THEN
      RAISE EXCEPTION 'REFUND_BLOCKED_BY_PAYOUT: %', v_owed - v_balance USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'tournament_id', p_tournament_id,
    'refunds',       cardinality(v_payments),
    'total_cents',   cardinality(v_payments)::bigint * p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION refund_part_of_fee(uuid, uuid[], integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refund_part_of_fee(uuid, uuid[], integer, text, uuid) TO service_role;
