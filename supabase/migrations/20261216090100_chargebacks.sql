-- =============================================================================
-- Chargebacks (#916), part 2.
--
-- When a payer disputes a payment with their card issuer or e-wallet, CHIP pulls
-- the money back out of the Collect balance and sends payment.charged_back; a
-- dispute the merchant wins sends payment.chargeback_reversed. The app ignored
-- both, so the ledger kept counting money that had gone, and the organizer could
-- be paid it.
--
-- Decisions (#916):
--   * The organizer bears the loss, as Organizer Agreement sections 8 and 12
--     provide. A chargeback on a registration is booked like a refund of the
--     lines it covers: a type='chargeback' payments row per line with the line's
--     gross, platform fee and net, so it reduces net_revenue_cents and
--     net_payout_cents by the line's net and MCT forgoes its commission on it,
--     as with a refund. If the organizer has already been paid, net_payout_cents
--     goes negative: that is the repayable shortfall, and any later revenue on
--     the tournament nets against it before anything more is paid.
--   * An open chargeback on a registration blocks payouts and early payouts
--     (tournament_payout_block_reason 'chargeback_open') until it is reversed or
--     an admin closes it as lost. CHIP sends no event when a dispute is lost.
--   * The registration stays confirmed. A chargeback isn't a refund, and the
--     refund policy (#592) doesn't cover it; the player is listed against the
--     chargeback for the organizer and admins.
--   * A chargeback on a sponsor's prize_funding payment reduces what the pool
--     counts as funded (prize_pool_position.funded), so awards can't be
--     approved beyond what is still collected, a platform pool that is no longer
--     fully funded stops new registrations (prize_pool_blocks_registration), and
--     that funder's share is left out of any later return to funders.
--
-- Matching. A chargeback's Payment links to the original purchase (related_to):
-- a checkout attempt or a prize_fundings row. On an attempt, as with refunds
-- made in the CHIP dashboard (#498), the amount must equal either all of the
-- attempt's paid lines not refunded or already charged back, or exactly one of
-- them (the earliest). Anything else is still recorded, open, so it blocks
-- payouts and alerts admins, but books nothing: the admin decides by hand.
--
-- A reversal sets the chargeback 'reversed' and its ledger rows to 'failed':
-- the money was not, in the end, taken. CHIP's documentation doesn't say
-- whether the reversal event carries the chargeback's own Payment id or a new
-- one, so record_chargeback_reversal matches either, then falls back to the one
-- unreversed chargeback on the purchase, and keeps the reversal's id so a
-- redelivery is a no-op.
--
-- Idempotent on CHIP's Payment id (chargebacks.chip_payment_id is unique), and
-- every write takes the tournament lock first, the order every payout and
-- refund function uses.
-- =============================================================================

CREATE TYPE chargeback_status AS ENUM ('open', 'reversed', 'lost');

CREATE TABLE chargebacks (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chip_payment_id          varchar(255) NOT NULL UNIQUE,
  reversal_chip_payment_id varchar(255) UNIQUE,
  chip_purchase_id         varchar(255) NOT NULL,
  tournament_id            uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  checkout_attempt_id      uuid REFERENCES checkout_attempts(id) ON DELETE RESTRICT,
  prize_funding_id         uuid REFERENCES prize_fundings(id) ON DELETE RESTRICT,
  amount_cents             integer NOT NULL,
  payment_method           varchar(50),
  status                   chargeback_status NOT NULL DEFAULT 'open',
  opened_at                timestamptz NOT NULL DEFAULT now(),
  resolved_at              timestamptz,
  resolved_by              uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT chk_chargeback_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_chargeback_one_purchase
    CHECK ((checkout_attempt_id IS NULL) <> (prize_funding_id IS NULL)),
  CONSTRAINT chk_chargeback_resolved_shape
    CHECK ((status = 'open') = (resolved_at IS NULL))
);

CREATE INDEX idx_chargebacks_tournament ON chargebacks (tournament_id);
CREATE INDEX idx_chargebacks_purchase ON chargebacks (chip_purchase_id);

COMMENT ON TABLE chargebacks IS
  'A payer''s dispute that CHIP charged back (#916): one row per CHIP Payment, booked as type=chargeback payments rows linked by payments.chargeback_id.';

ALTER TABLE chargebacks ENABLE ROW LEVEL SECURITY;

ALTER TABLE payments
  ADD COLUMN chargeback_id uuid REFERENCES chargebacks(id) ON DELETE RESTRICT,
  ADD CONSTRAINT chk_chargeback_payment_link
    CHECK ((type = 'chargeback') = (chargeback_id IS NOT NULL));

CREATE INDEX idx_payments_chargeback ON payments (chargeback_id) WHERE chargeback_id IS NOT NULL;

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

-- tournament_payout_summary gains the chargeback totals, appended (a view can
-- only gain columns at the end). Registration chargebacks come off the
-- organizer's figures; prize funding chargebacks come off the pool. Otherwise
-- as in 20261212090100_prize_pool_returns.sql.
CREATE OR REPLACE VIEW tournament_payout_summary
WITH (security_invoker = true) AS
WITH payment_totals AS (
  SELECT
    tournament_id,
    organization_id,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_registration_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS registration_fee_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_registration_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_refunded_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS refunded_fee_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_refunded_cents,
    SUM(CASE WHEN type = 'prize_funding' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_funding_cents,
    SUM(CASE WHEN type = 'player_prize' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prizes_cents,
    SUM(CASE WHEN type = 'organizer_payout' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_payouts_cents,
    SUM(CASE WHEN type = 'prize_return' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_returned_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN gross_amount_cents ELSE 0 END
    ) AS total_charged_back_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN platform_fee_cents ELSE 0 END
    ) AS charged_back_fee_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN net_amount_cents ELSE 0 END
    ) AS net_charged_back_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NULL
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_charged_back_cents
  FROM payments
  GROUP BY tournament_id, organization_id
)
SELECT
  tournament_id,
  organization_id,
  total_registration_cents,
  total_refunded_cents,
  total_prize_funding_cents,
  total_prizes_cents,
  total_payouts_cents,
  total_registration_cents - total_refunded_cents - total_charged_back_cents
    AS net_collected_cents,
  registration_fee_cents - refunded_fee_cents - charged_back_fee_cents
    AS effective_platform_fee_cents,
  net_registration_cents - net_refunded_cents - net_charged_back_cents
    AS net_revenue_cents,
  (net_registration_cents - net_refunded_cents - net_charged_back_cents)
    - total_payouts_cents AS net_payout_cents,
  total_prize_funding_cents - total_prize_charged_back_cents
    - total_prizes_cents - total_prize_returned_cents
    AS prize_pool_balance_cents,
  total_prize_returned_cents,
  total_charged_back_cents,
  total_prize_charged_back_cents
FROM payment_totals;

-- prize_pool_position counts a pool as funded net of chargebacks. Otherwise as
-- in 20261212090100_prize_pool_returns.sql.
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

-- queue_prize_pool_return leaves a funder's charged-back money out of what can
-- be returned to them. Otherwise as in 20261212090100_prize_pool_returns.sql.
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

-- tournament_payout_block_reason gains 'chargeback_open': an open chargeback on
-- a registration. Otherwise as in 006_payment_functions.sql.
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
      SELECT 1 FROM refunds rf
      JOIN registrations r ON r.id = rf.registration_id
      WHERE r.tournament_id = p_tournament_id
        AND rf.status <> 'rejected'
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

-- Records a payment.charged_back. Returns jsonb:
--   {recorded:false, reason:'unknown_purchase'}            no attempt or funding has the purchase
--   {recorded:false, reason:'already_recorded', ...}       a redelivery
--   {recorded:true, chargeback_id, tournament_id, kind, booked_cents,
--    organizer_loss_cents, registration_ids, shortfall_cents}
-- booked_cents 0 means the amount matched no lines: recorded, open, unbooked.
-- shortfall_cents is what the organizer now owes back (registration) or what
-- the pool has paid out beyond what it still holds (prize funding).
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
    SELECT * INTO v_funding FROM prize_fundings WHERE chip_transaction_id = p_chip_purchase_id;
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
          WHERE rf.registration_id = p.registration_id AND rf.status <> 'rejected'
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
$$;

-- Records a payment.chargeback_reversed. Returns jsonb:
--   {recorded:false, reason:'unknown_chargeback'}       nothing to reverse
--   {recorded:false, reason:'already_recorded', ...}    a redelivery
--   {recorded:true, chargeback_id, tournament_id, kind, restored_cents}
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
    UPDATE payments SET status = 'failed'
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
$$;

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
      JOIN users u ON u.id = r.user_id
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
  LEFT JOIN users payer ON payer.id = a.payer_user_id
  WHERE p_tournament_id IS NULL OR cb.tournament_id = p_tournament_id
  ORDER BY cb.status = 'open' DESC, cb.opened_at DESC, cb.id;
$$;

REVOKE EXECUTE ON FUNCTION prize_funding_charged_back_cents FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_chargeback                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_chargeback_reversal       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION close_chargeback                 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_chargebacks                 FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION prize_funding_charged_back_cents TO service_role;
GRANT EXECUTE ON FUNCTION record_chargeback                TO service_role;
GRANT EXECUTE ON FUNCTION record_chargeback_reversal       TO service_role;
GRANT EXECUTE ON FUNCTION close_chargeback                 TO service_role;
GRANT EXECUTE ON FUNCTION list_chargebacks                 TO service_role;
