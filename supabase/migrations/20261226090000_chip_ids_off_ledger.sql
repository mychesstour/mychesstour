-- =============================================================================
-- Keep CHIP ids off the payments ledger (#957, from the #861 review).
--
-- payments.chip_transaction_id meant something different for each payment
-- type: the CHIP refund id on a refund, 'send_' || instruction id on a payout
-- or prize (the prefix only dodged the unique index), the purchase id on a
-- prize funding. Out-of-band refunds put the refund id on the first line only,
-- for the same unique index. The ledger now holds no CHIP ids: each payments
-- row is reached from its source row, and the source row holds the CHIP id.
--
--   checkout_attempts        chip_purchase_id
--   refunds                  chip_refund_id
--   payouts, prize_awards    chip_send_instruction_id
--   prize_fundings           chip_purchase_id (renamed from chip_transaction_id)
--   prize_returns            chip_refund_id
--   chargebacks              chip_payment_id
--
-- refunds gains payment_id -> payments (RESTRICT), set when the refund is
-- processed, like payouts, prize_fundings and prize_returns. Processed
-- refunds are backfilled from their registration's refund payment.
--
-- payments.chip_transaction_id, idx_payments_chip_transaction and
-- payments.checkout_url are dropped, with chk_registration_purchase_on_attempt,
-- which only kept both NULL on registration lines. checkout_url never had a
-- writer: readers use checkout_attempts.checkout_url and
-- prize_fundings.checkout_url.
--
-- book_prize_return loses its p_chip_refund_id argument, which it only copied
-- onto the ledger row; settle_prize_return already stores it on prize_returns.
-- =============================================================================

-- ---- refunds.payment_id ----------------------------------------------------

ALTER TABLE refunds
  ADD COLUMN payment_id uuid REFERENCES payments (id) ON DELETE RESTRICT;

UPDATE refunds rf
   SET payment_id = (
     SELECT p.id FROM payments p
      WHERE p.type = 'refund' AND p.registration_id = rf.registration_id
      ORDER BY p.created_at, p.id
      LIMIT 1)
 WHERE rf.processed_at IS NOT NULL;

ALTER TABLE refunds
  ADD CONSTRAINT chk_refund_settled_shape CHECK ((processed_at IS NULL) = (payment_id IS NULL));

-- ---- prize_fundings.chip_purchase_id ----------------------------------------

ALTER TABLE prize_fundings RENAME COLUMN chip_transaction_id TO chip_purchase_id;
ALTER INDEX uniq_prize_fundings_chip_transaction RENAME TO uniq_prize_fundings_chip_purchase;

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
$function$;

-- ---- writers stop putting CHIP ids on payments ------------------------------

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
      SET status         = 'approved',
          chip_refund_id = p_chip_refund_id,
          payment_id     = v_payment,
          reviewed_at    = COALESCE(reviewed_at, now()),
          processed_at   = now()
      WHERE id = p_refund_id;

    v_settled := true;
  ELSE
    -- Failure: record the CHIP refund id for traceability but leave the refund
    -- pending/unprocessed so a retry can re-fire it.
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
        SELECT 1 FROM refunds rf WHERE rf.registration_id = p.registration_id AND rf.status <> 'rejected'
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
    INSERT INTO refunds (registration_id, refund_amount_cents, reason, status, requested_by, requested_at)
    SELECT r.id, p.gross_amount_cents, 'chip_dashboard', 'pending', NULL, now()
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
BEGIN
  SELECT * INTO v_payout FROM payouts WHERE id = p_payout_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout % not found', p_payout_id USING ERRCODE = 'P0002';
  END IF;

  IF v_payout.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'payout_id',         v_payout.id,
      'tournament_id',     v_payout.tournament_id,
      'already_processed', true,
      'settled',           true,
      'paid',              v_payout.status = 'paid',
      'paid_after_failed', p_paid AND v_payout.status = 'failed'
    );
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
          processed_at             = now()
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
    'over_payout',       v_over_payout
  );
END;
$function$;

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
BEGIN
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'award_id',          v_award.id,
      'tournament_id',     v_award.tournament_id,
      'already_processed', true,
      'settled',           true,
      'paid',              v_award.status = 'paid',
      'paid_after_failed', p_paid AND v_award.status = 'failed'
    );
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
      'player_prize', v_award.tournament_id, v_award.user_id, v_award.organization_id,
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
    'over_award',        v_over_award
  );
END;
$function$;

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

DROP FUNCTION book_prize_return(uuid, integer, character varying, character varying);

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

REVOKE EXECUTE ON FUNCTION book_prize_return(uuid, integer, character varying) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION book_prize_return(uuid, integer, character varying) TO service_role;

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

-- ---- payments loses its CHIP columns -----------------------------------------

ALTER TABLE payments DROP CONSTRAINT chk_registration_purchase_on_attempt;
DROP INDEX idx_payments_chip_transaction;
ALTER TABLE payments
  DROP COLUMN chip_transaction_id,
  DROP COLUMN checkout_url;
