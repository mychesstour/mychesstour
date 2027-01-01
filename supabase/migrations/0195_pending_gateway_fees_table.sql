-- =============================================================================
-- pending_gateway_fees (#1283, ADR 0047)
-- Every settled source whose CHIP fee isn't known yet. No row here and no entry
-- in the ledger means CHIP charged nothing. It is a work list, not a record: rows
-- are deleted, and it isn't audited.
-- =============================================================================

CREATE TABLE pending_gateway_fees (
  id                           bigint GENERATED ALWAYS AS IDENTITY,
  checkout_attempt_id          uuid,
  checkout_refund_id           integer,
  payout_id                    uuid,
  organization_bank_account_id uuid,
  gateway_bank_account_id      bigint,
  -- CHIP's last answer: 0, or null when it named no fee or wasn't asked. A 0
  -- can still turn into a fee, so it is only believed after a while.
  last_answer_cents            integer,
  last_asked_at                timestamptz,
  created_at                   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT pending_gateway_fees_pkey PRIMARY KEY (id),
  CONSTRAINT pending_gateway_fees_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE CASCADE,
  CONSTRAINT pending_gateway_fees_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE CASCADE,
  CONSTRAINT pending_gateway_fees_payout_id_fkey FOREIGN KEY (payout_id)
    REFERENCES payouts(id) ON DELETE CASCADE,
  -- Restrict: a replaced account whose fee isn't booked yet is masked, not deleted.
  CONSTRAINT pending_gateway_fees_organization_bank_account_id_fkey FOREIGN KEY (organization_bank_account_id)
    REFERENCES organization_bank_accounts(id) ON DELETE RESTRICT,
  CONSTRAINT uq_pending_gateway_fees_source
    UNIQUE NULLS NOT DISTINCT (checkout_attempt_id, checkout_refund_id, payout_id,
                               organization_bank_account_id, gateway_bank_account_id),
  CONSTRAINT chk_pending_gateway_fees_source
    CHECK (num_nonnulls(checkout_attempt_id, checkout_refund_id, payout_id, organization_bank_account_id) = 1),
  CONSTRAINT chk_pending_gateway_fees_organization_bank_account
    CHECK ((organization_bank_account_id IS NULL) = (gateway_bank_account_id IS NULL)),
  CONSTRAINT chk_pending_gateway_fees_last_answer
    CHECK ((last_answer_cents IS NULL) OR (last_answer_cents = 0 AND last_asked_at IS NOT NULL))
);
