-- =============================================================================
-- Where a gateway fee comes from, and the ones not known yet (#1283, ADR 0047)
--
-- A gateway_fee entry had no writer. Before it gets one (533):
--
-- A fee points at the checkout refund, not at a refund. CHIP makes one refund
-- for everyone refunded on a checkout (523) and charges for it once.
--
-- A bank account verification is a fifth source. It belongs to an organization
-- and to no tournament, so its fee is the one entry without a tournament_id.
-- gateway_bank_account_id says which registration was charged: when CHIP no
-- longer has an account it is registered again under a new id, and that is a
-- new fee. The ledger points at the bank account and restricts its delete, so
-- set_organization_bank_account masks a replaced account that was charged for,
-- as it does one that was paid out to.
--
-- pending_gateway_fees holds every settled source whose fee isn't known yet.
-- No row there and no entry in the ledger means CHIP charged nothing. It is a
-- work list, not a record: rows are deleted, and it isn't audited.
-- =============================================================================

-- ---- the ledger's sources ---------------------------------------------------

ALTER TABLE ledger
  ALTER COLUMN tournament_id DROP NOT NULL,
  ADD COLUMN checkout_refund_id           integer,
  ADD COLUMN organization_bank_account_id uuid,
  ADD COLUMN gateway_bank_account_id      bigint,
  ADD CONSTRAINT ledger_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE RESTRICT,
  -- The account must be the organization's.
  ADD CONSTRAINT ledger_organization_bank_account_id_organization_id_fkey
    FOREIGN KEY (organization_bank_account_id, organization_id)
    REFERENCES organization_bank_accounts(id, organization_id) ON DELETE RESTRICT,
  DROP CONSTRAINT chk_ledger_refund,
  DROP CONSTRAINT chk_ledger_gateway_fee,
  ADD CONSTRAINT chk_ledger_refund
    CHECK ((type = 'refund') = (refund_id IS NOT NULL)),
  ADD CONSTRAINT chk_ledger_checkout_refund
    CHECK ((checkout_refund_id IS NULL) OR (type = 'gateway_fee')),
  ADD CONSTRAINT chk_ledger_organization_bank_account
    CHECK (((organization_bank_account_id IS NULL) OR (type = 'gateway_fee'))
           AND ((organization_bank_account_id IS NULL) = (gateway_bank_account_id IS NULL))),
  ADD CONSTRAINT chk_ledger_tournament
    CHECK ((tournament_id IS NULL) = (organization_bank_account_id IS NOT NULL)),
  -- A fee has exactly one source.
  ADD CONSTRAINT chk_ledger_gateway_fee
    CHECK ((type <> 'gateway_fee')
           OR (num_nonnulls(checkout_attempt_id, checkout_refund_id, payout_id, chargeback_id,
                            organization_bank_account_id) = 1));

-- One fee per source, and per registration of a bank account.
DROP INDEX uq_ledger_gateway_fee;
CREATE UNIQUE INDEX uq_ledger_gateway_fee
  ON ledger (checkout_attempt_id, checkout_refund_id, payout_id, chargeback_id,
             organization_bank_account_id, gateway_bank_account_id) NULLS NOT DISTINCT
  WHERE type = 'gateway_fee';

-- ---- fees not known yet -----------------------------------------------------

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

ALTER TABLE pending_gateway_fees ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view the fees not known yet"
ON pending_gateway_fees FOR SELECT
USING (has_global_permission('platform.payment.read'));
