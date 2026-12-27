-- =============================================================================
-- payouts (#1118)
-- One CHIP Send transfer of money out to an organization, one row per
-- attempt. A failed payout is terminal; a retry is a new row (superseded_by
-- links the failed one). Why the money is sent is the row's source: an
-- approved early_payout_requests row, or none for the automatic payout
-- after the tournament. The request and its review moved to
-- early_payout_requests; organization_id is dropped (the tournament has
-- it). What CHIP says actually left is the payout entry on ledger; the
-- commit-time check that ties status = 'paid' to that entry
-- (trg_payouts_booked) comes with ledger (#1119).
-- =============================================================================

CREATE TYPE payout_status AS ENUM ('pending', 'processing', 'paid', 'failed');

CREATE TABLE payouts (
  id                        uuid NOT NULL DEFAULT gen_random_uuid(),
  tournament_id             uuid NOT NULL,
  recipient_org_id          uuid NOT NULL,
  recipient_org_bank_acc_id uuid,
  early_payout_request_id   integer,
  superseded_by             uuid,
  amount_cents              integer NOT NULL,
  status                    payout_status NOT NULL DEFAULT 'pending',
  requested_by              uuid,
  chip_send_instruction_id  bigint,
  send_budget_request_id    integer,
  chip_receipt_url          text,
  failure_reason            text,
  sent_at                   timestamptz,
  processed_at              timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT payouts_pkey PRIMARY KEY (id),
  -- The account must be the recipient's. Restrict, not set null: an account
  -- a payout points at is only ever masked, never deleted.
  CONSTRAINT payouts_recipient_org_bank_acc_id_recipient_org_id_fkey
    FOREIGN KEY (recipient_org_bank_acc_id, recipient_org_id)
    REFERENCES organization_bank_accounts(id, organization_id) ON DELETE RESTRICT,
  -- The request must be the same tournament's.
  CONSTRAINT payouts_early_payout_request_id_tournament_id_fkey
    FOREIGN KEY (early_payout_request_id, tournament_id)
    REFERENCES early_payout_requests(id, tournament_id) ON DELETE RESTRICT,
  CONSTRAINT payouts_recipient_org_id_fkey FOREIGN KEY (recipient_org_id)
    REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT payouts_requested_by_fkey FOREIGN KEY (requested_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT payouts_send_budget_request_id_fkey FOREIGN KEY (send_budget_request_id)
    REFERENCES send_budget_requests(id) ON DELETE RESTRICT,
  CONSTRAINT payouts_superseded_by_fkey FOREIGN KEY (superseded_by)
    REFERENCES payouts(id) ON DELETE SET NULL,
  CONSTRAINT payouts_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  CONSTRAINT chk_payouts_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_payouts_failure_reason CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  CONSTRAINT chk_payouts_processed_at CHECK ((status IN ('paid', 'failed')) = (processed_at IS NOT NULL)),
  CONSTRAINT chk_payouts_sent_at CHECK ((status <> 'processing') OR (sent_at IS NOT NULL)),
  CONSTRAINT chk_payouts_superseded_failed CHECK ((superseded_by IS NULL) OR (status IN ('failed', 'paid')))
);

CREATE UNIQUE INDEX uq_payouts_automatic_per_tournament
  ON payouts (tournament_id)
  WHERE (early_payout_request_id IS NULL) AND (status IN ('pending', 'processing'));

-- A request is paid by one transfer; only a failed one may be retried. One
-- that was retried and then completed after all keeps its superseded_by and
-- isn't counted: that money left, so settle_payout must be able to book it.
CREATE UNIQUE INDEX uq_payouts_per_early_request
  ON payouts (early_payout_request_id)
  WHERE (status <> 'failed') AND (superseded_by IS NULL);

-- One early payout in flight per tournament.
CREATE UNIQUE INDEX uq_payouts_live_early_per_tournament
  ON payouts (tournament_id)
  WHERE (early_payout_request_id IS NOT NULL) AND (status IN ('pending', 'processing'));

CREATE UNIQUE INDEX uq_payouts_chip_send_instruction
  ON payouts (chip_send_instruction_id)
  WHERE chip_send_instruction_id IS NOT NULL;
