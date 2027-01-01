-- =============================================================================
-- pending_gateway_fees: functions (#1283)
-- =============================================================================

-- The only writer of a gateway_fee entry (#1283, ADR 0047). It is told what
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
