-- =============================================================================
-- ledger (#1119)
-- Every movement of money into or out of the platform's CHIP account, one
-- row per movement: entry fees in, refunds and payouts out, chargebacks out
-- and their reversals back in, money an organizer paid back, and CHIP's own
-- fees. Signed: positive into the account, negative out, so a balance (the
-- account's or a tournament's) is the sum of amount_cents.
--
-- Append-only (guard_append_only, 123, refuses every edit, and every delete
-- but a retention purge's): a row records money that has already moved, so there is no
-- status; a correction is a new row (a won dispute adds chargeback_reversal
-- rows). Each row points at what it books, one source per type. Written
-- only by settle_checkout_attempt, settle_refund, record_out_of_band_refund,
-- settle_payout, record_chargeback, record_chargeback_reversal and
-- record_payout_adjustment. gateway_fee entries are the platform's cost and
-- never count toward what an organizer is owed (tournament_payout_summary
-- leaves them out). organization_id is always the organizing organization,
-- even when a beneficiary is paid.
-- =============================================================================

CREATE TYPE ledger_entry_type AS ENUM (
  'checkout', 'refund', 'payout', 'chargeback', 'chargeback_reversal', 'adjustment', 'gateway_fee'
);

CREATE TABLE ledger (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  type                ledger_entry_type NOT NULL,
  amount_cents        integer NOT NULL,
  currency            char(3) NOT NULL DEFAULT 'MYR',
  tournament_id       uuid NOT NULL,
  organization_id     uuid NOT NULL,
  checkout_attempt_id uuid,
  payment_id          bigint,
  refund_id           integer,
  payout_id           uuid,
  chargeback_id       integer,
  manual_reference    text,
  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ledger_pkey PRIMARY KEY (id),
  CONSTRAINT ledger_chargeback_id_fkey FOREIGN KEY (chargeback_id)
    REFERENCES chargebacks(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_payment_id_fkey FOREIGN KEY (payment_id)
    REFERENCES payments(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_payout_id_fkey FOREIGN KEY (payout_id)
    REFERENCES payouts(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_refund_id_fkey FOREIGN KEY (refund_id)
    REFERENCES refunds(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  CONSTRAINT chk_ledger_amount_sign
    CHECK ((amount_cents <> 0)
           AND ((type IN ('checkout', 'chargeback_reversal', 'adjustment')) = (amount_cents > 0))),
  CONSTRAINT chk_ledger_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_ledger_checkout
    CHECK (((type <> 'checkout') OR (checkout_attempt_id IS NOT NULL))
           AND ((checkout_attempt_id IS NULL) OR (type IN ('checkout', 'gateway_fee')))),
  CONSTRAINT chk_ledger_payment
    CHECK ((type IN ('refund', 'chargeback', 'chargeback_reversal')) = (payment_id IS NOT NULL)),
  CONSTRAINT chk_ledger_refund
    CHECK (((type <> 'refund') OR (refund_id IS NOT NULL))
           AND ((refund_id IS NULL) OR (type IN ('refund', 'gateway_fee')))),
  CONSTRAINT chk_ledger_payout
    CHECK (((type <> 'payout') OR (payout_id IS NOT NULL))
           AND ((payout_id IS NULL) OR (type IN ('payout', 'gateway_fee')))),
  CONSTRAINT chk_ledger_chargeback
    CHECK (((type NOT IN ('chargeback', 'chargeback_reversal')) OR (chargeback_id IS NOT NULL))
           AND ((chargeback_id IS NULL) OR (type IN ('chargeback', 'chargeback_reversal', 'gateway_fee')))),
  -- A fee has exactly one source.
  CONSTRAINT chk_ledger_gateway_fee
    CHECK ((type <> 'gateway_fee')
           OR (num_nonnulls(checkout_attempt_id, refund_id, payout_id, chargeback_id) = 1)),
  CONSTRAINT chk_ledger_manual_reference CHECK ((type = 'adjustment') = (manual_reference IS NOT NULL)),
  CONSTRAINT chk_ledger_manual_reference_not_blank
    CHECK ((manual_reference IS NULL) OR (btrim(manual_reference) <> ''))
);

-- A purchase is booked once.
CREATE UNIQUE INDEX uq_ledger_checkout
  ON ledger (checkout_attempt_id)
  WHERE type = 'checkout';

-- A refund is booked once.
CREATE UNIQUE INDEX uq_ledger_refund
  ON ledger (refund_id)
  WHERE type = 'refund';

-- A payout is booked once.
CREATE UNIQUE INDEX uq_ledger_payout
  ON ledger (payout_id)
  WHERE type = 'payout';

-- Within a dispute, a line is charged back once and reversed at most once.
CREATE UNIQUE INDEX uq_ledger_chargeback_line
  ON ledger (chargeback_id, payment_id, type)
  WHERE type IN ('chargeback', 'chargeback_reversal');

-- One fee per source.
CREATE UNIQUE INDEX uq_ledger_gateway_fee
  ON ledger (checkout_attempt_id, refund_id, payout_id, chargeback_id) NULLS NOT DISTINCT
  WHERE type = 'gateway_fee';
