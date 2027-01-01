-- =============================================================================
-- Booking CHIP's fees (#1283, ADR 0047)
--
-- record_gateway_fee is the only writer of a gateway_fee entry. It is told what
-- CHIP said the fee of one source is:
--   more than 0   the entry is booked, once
--   0             CHIP charged nothing when p_final, else it may not be filled
--                 in yet, and the source stays in pending_gateway_fees
--   null          CHIP named no fee; the source stays in pending_gateway_fees
-- The daily job (/api/v1/cron/gateway-fees) works through what is pending.
--
-- Every function that settles something calls it in the same transaction, with
-- the fee when CHIP's payload has one. A missing fee never stops a settlement.
-- A repeat of a settled payment or refund still books a fee the first time
-- lacked. A payout never has one to pass: CHIP lists it apart from the payout.
--
-- record_bank_account_registration keeps CHIP's id for a bank account and marks
-- its verification fee pending in one step, so the account can't be replaced,
-- and its row deleted, before the price is read. A verdict that arrives first
-- does the same.
-- =============================================================================

CREATE FUNCTION record_gateway_fee(
  p_fee_cents                    integer,
  p_checkout_attempt_id          uuid    DEFAULT NULL,
  p_checkout_refund_id           integer DEFAULT NULL,
  p_payout_id                    uuid    DEFAULT NULL,
  p_organization_bank_account_id uuid    DEFAULT NULL,
  p_gateway_bank_account_id      bigint  DEFAULT NULL,
  p_final                        boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_org_id        uuid;
  v_currency      char(3) := 'MYR';
  v_result        text;
BEGIN
  IF num_nonnulls(p_checkout_attempt_id, p_checkout_refund_id, p_payout_id, p_organization_bank_account_id) <> 1
     OR (p_organization_bank_account_id IS NULL) <> (p_gateway_bank_account_id IS NULL) THEN
    RAISE EXCEPTION 'a gateway fee has exactly one source' USING ERRCODE = '22023';
  END IF;

  IF p_organization_bank_account_id IS NOT NULL THEN
    SELECT organization_id INTO v_org_id
    FROM organization_bank_accounts WHERE id = p_organization_bank_account_id;
  ELSIF p_payout_id IS NOT NULL THEN
    SELECT p.tournament_id, t.organization_id INTO v_tournament_id, v_org_id
    FROM payouts p JOIN tournaments t ON t.id = p.tournament_id
    WHERE p.id = p_payout_id;
  ELSE
    SELECT c.tournament_id, t.organization_id, c.currency INTO v_tournament_id, v_org_id, v_currency
    FROM checkout_attempts c JOIN tournaments t ON t.id = c.tournament_id
    WHERE c.id = COALESCE(p_checkout_attempt_id,
                          (SELECT checkout_attempt_id FROM checkout_refunds WHERE id = p_checkout_refund_id));
  END IF;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'the source of the gateway fee was not found' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1 FROM ledger
    WHERE type = 'gateway_fee'
      AND checkout_attempt_id          IS NOT DISTINCT FROM p_checkout_attempt_id
      AND checkout_refund_id           IS NOT DISTINCT FROM p_checkout_refund_id
      AND payout_id                    IS NOT DISTINCT FROM p_payout_id
      AND organization_bank_account_id IS NOT DISTINCT FROM p_organization_bank_account_id
      AND gateway_bank_account_id      IS NOT DISTINCT FROM p_gateway_bank_account_id
      AND chargeback_id IS NULL
  ) THEN
    v_result := 'already_booked';
  ELSIF p_fee_cents > 0 THEN
    INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, checkout_attempt_id,
                        checkout_refund_id, payout_id, organization_bank_account_id, gateway_bank_account_id)
    VALUES ('gateway_fee', -p_fee_cents, v_currency, v_tournament_id, v_org_id, p_checkout_attempt_id,
            p_checkout_refund_id, p_payout_id, p_organization_bank_account_id, p_gateway_bank_account_id)
    ON CONFLICT DO NOTHING;
    v_result := CASE WHEN FOUND THEN 'booked' ELSE 'already_booked' END;
  ELSIF p_fee_cents = 0 AND p_final THEN
    v_result := 'no_fee';
  ELSE
    INSERT INTO pending_gateway_fees AS f (checkout_attempt_id, checkout_refund_id, payout_id,
                                           organization_bank_account_id, gateway_bank_account_id,
                                           last_answer_cents, last_asked_at)
    VALUES (p_checkout_attempt_id, p_checkout_refund_id, p_payout_id,
            p_organization_bank_account_id, p_gateway_bank_account_id,
            CASE WHEN p_fee_cents = 0 THEN 0 END, CASE WHEN p_fee_cents = 0 THEN now() END)
    ON CONFLICT ON CONSTRAINT uq_pending_gateway_fees_source
    DO UPDATE SET last_answer_cents = EXCLUDED.last_answer_cents, last_asked_at = now();
    RETURN 'pending';
  END IF;

  DELETE FROM pending_gateway_fees
  WHERE checkout_attempt_id          IS NOT DISTINCT FROM p_checkout_attempt_id
    AND checkout_refund_id           IS NOT DISTINCT FROM p_checkout_refund_id
    AND payout_id                    IS NOT DISTINCT FROM p_payout_id
    AND organization_bank_account_id IS NOT DISTINCT FROM p_organization_bank_account_id
    AND gateway_bank_account_id      IS NOT DISTINCT FROM p_gateway_bank_account_id;
  RETURN v_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION record_gateway_fee(integer, uuid, integer, uuid, uuid, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_gateway_fee(integer, uuid, integer, uuid, uuid, bigint, boolean) TO service_role;

-- ---- payments ---------------------------------------------------------------

-- As in 531, with the fee.
DROP FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar);
CREATE OR REPLACE FUNCTION settle_checkout_attempt(
  p_checkout_attempt_id uuid,
  p_paid                boolean,
  p_amount_cents        integer DEFAULT NULL,
  p_payment_method      varchar(50) DEFAULT NULL,
  p_gateway_fee_cents   integer DEFAULT NULL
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
    IF v_attempt.status = 'paid' THEN
      IF p_gateway_fee_cents > 0 THEN
        PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_attempt_id => p_checkout_attempt_id);
      END IF;
    ELSE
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
          PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_attempt_id => p_checkout_attempt_id);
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

REVOKE EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_checkout_attempt(uuid, boolean, integer, varchar, integer) TO service_role;

-- ---- refunds ----------------------------------------------------------------

-- As in 531, with the fee.
DROP FUNCTION settle_refund(integer, varchar, boolean);
CREATE OR REPLACE FUNCTION settle_refund(
  p_checkout_refund_id integer,
  p_chip_refund_id     varchar(255),
  p_paid               boolean,
  p_gateway_fee_cents  integer DEFAULT NULL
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
    IF p_paid AND p_gateway_fee_cents > 0 THEN
      PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_refund_id => v_refund.id);
    END IF;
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
    PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_refund_id => v_refund.id);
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

REVOKE EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean, integer) TO service_role;

-- As in 531, with the fee.
DROP FUNCTION record_out_of_band_refund(varchar, varchar, integer);
CREATE OR REPLACE FUNCTION record_out_of_band_refund(
  p_chip_purchase_id  varchar(255),
  p_chip_refund_id    varchar(255),
  p_amount_cents      integer,
  p_gateway_fee_cents integer DEFAULT NULL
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

  SELECT id INTO v_parent_id FROM checkout_refunds WHERE chip_refund_id = p_chip_refund_id;
  IF FOUND THEN
    IF p_gateway_fee_cents > 0 THEN
      PERFORM record_gateway_fee(p_gateway_fee_cents, p_checkout_refund_id => v_parent_id);
    END IF;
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

  PERFORM settle_refund(v_parent_id, p_chip_refund_id, true, p_gateway_fee_cents);

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_regs),
    'amount_cents',     p_amount_cents
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_out_of_band_refund(varchar, varchar, integer, integer) TO service_role;

-- ---- payouts ----------------------------------------------------------------

-- As in 473. CHIP's fee is asked for by the daily job.
CREATE OR REPLACE FUNCTION settle_payout(
  p_payout_id                uuid,
  p_chip_send_instruction_id bigint,
  p_paid                     boolean,
  p_amount_cents             integer DEFAULT NULL,
  p_receipt_url              text DEFAULT NULL,
  p_failure_reason           text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout      payouts;
  v_org_id      uuid;
  v_instruction bigint;
  v_settled     integer;
  v_over_payout boolean := false;
  v_late        boolean := false;
  v_retry       payouts;
  v_retry_id    uuid;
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

    v_late := true;
    v_retry_id := v_payout.superseded_by;
    IF v_retry_id IS NOT NULL THEN
      -- A retry that failed may have been retried too: the last one counts.
      WHILE v_retry_id IS NOT NULL LOOP
        SELECT * INTO v_retry FROM payouts WHERE id = v_retry_id FOR UPDATE;
        EXIT WHEN v_retry.status <> 'failed';
        v_retry_id := v_retry.superseded_by;
      END LOOP;
      v_retry_was := v_retry.status;
      IF v_retry.status = 'pending' THEN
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

    SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_payout.tournament_id;
    INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, payout_id)
    VALUES ('payout', -v_settled, v_payout.tournament_id, v_org_id, p_payout_id);
    PERFORM record_gateway_fee(NULL, p_payout_id => p_payout_id);

    UPDATE payouts
    SET status                   = 'paid',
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
$$;

-- ---- bank account verifications ---------------------------------------------

CREATE FUNCTION record_bank_account_registration(
  p_bank_account_id      uuid,
  p_chip_bank_account_id bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE organization_bank_accounts
  SET chip_bank_account_id = p_chip_bank_account_id
  WHERE id = p_bank_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM record_gateway_fee(NULL, p_organization_bank_account_id => p_bank_account_id,
                             p_gateway_bank_account_id => p_chip_bank_account_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION record_bank_account_registration(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_bank_account_registration(uuid, bigint) TO service_role;

-- As in 253. A verdict for a registration we hadn't recorded marks its fee
-- pending.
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
  v_row        organization_bank_accounts;
  v_new_name   varchar(255) := left(NULLIF(btrim(p_bank_holder_name), ''), 255);
  v_reason     text := COALESCE(NULLIF(btrim(p_reason), ''), c_default_reason);
  v_new_status bank_account_status;
BEGIN
  SELECT * INTO v_row
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND OR NOT v_row.is_active THEN
    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'organization_id',   v_row.organization_id,
      'already_processed', true,
      'verified',          v_row.status IS NOT DISTINCT FROM 'verified',
      'status',            v_row.status,
      'is_active',         false
    );
  END IF;

  IF NOT (
    v_row.status = 'pending'
    OR (v_row.status = 'name_mismatch' AND v_row.chip_bank_holder_name IS NULL
        AND v_row.reviewed_at IS NULL AND p_verified AND v_new_name IS NOT NULL)
  ) THEN
    IF v_row.chip_bank_holder_name IS NULL AND v_new_name IS NOT NULL THEN
      UPDATE organization_bank_accounts
        SET chip_bank_holder_name = v_new_name
        WHERE id = p_bank_account_id;
    END IF;

    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'organization_id',   v_row.organization_id,
      'already_processed', true,
      'verified',          v_row.status = 'verified',
      'status',            v_row.status,
      'is_active',         true
    );
  END IF;

  v_new_status := CASE
    WHEN NOT p_verified THEN 'rejected'
    WHEN p_name_matched THEN 'verified'
    ELSE 'name_mismatch'
  END::bank_account_status;

  UPDATE organization_bank_accounts
    SET status                = v_new_status,
        checked_at            = now(),
        rejection_reason      = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
        chip_bank_holder_name = COALESCE(v_new_name, chip_bank_holder_name),
        chip_bank_account_id  = COALESCE(p_chip_bank_account_id, chip_bank_account_id)
    WHERE id = p_bank_account_id;

  IF p_chip_bank_account_id <> v_row.chip_bank_account_id
     OR (p_chip_bank_account_id IS NOT NULL AND v_row.chip_bank_account_id IS NULL) THEN
    PERFORM record_gateway_fee(NULL, p_organization_bank_account_id => p_bank_account_id,
                               p_gateway_bank_account_id => p_chip_bank_account_id);
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'organization_id',   v_row.organization_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         true
  );
END;
$$;

-- ---- what settled before this -----------------------------------------------

INSERT INTO pending_gateway_fees (checkout_attempt_id)
SELECT id FROM checkout_attempts WHERE status = 'paid' AND total_gross_cents > 0;

INSERT INTO pending_gateway_fees (checkout_refund_id)
SELECT id FROM checkout_refunds WHERE processed_at IS NOT NULL;

INSERT INTO pending_gateway_fees (payout_id)
SELECT id FROM payouts WHERE status = 'paid';

INSERT INTO pending_gateway_fees (organization_bank_account_id, gateway_bank_account_id)
SELECT id, chip_bank_account_id FROM organization_bank_accounts WHERE chip_bank_account_id IS NOT NULL;
