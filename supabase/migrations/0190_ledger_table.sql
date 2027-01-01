-- =============================================================================
-- ledger (#1119)
-- Every movement of money into or out of the platform's CHIP account, one
-- row per movement: entry fees in, refunds and payouts out, chargebacks out
-- and their reversals back in, money an organizer paid back, and CHIP's own
-- fees. Signed: positive into the account, negative out, so a balance (the
-- account's or a tournament's) is the sum of amount_cents.
--
-- Append-only (guard_append_only, 0048, refuses every edit, and every delete
-- but a retention purge's): a row records money that has already moved, so there is no
-- status; a correction is a new row (a won dispute adds chargeback_reversal
-- rows). Each row points at what it books, one source per type. Written
-- only by settle_checkout_attempt, settle_refund, record_out_of_band_refund,
-- settle_payout, record_chargeback, record_chargeback_reversal,
-- record_payout_adjustment and record_gateway_fee. gateway_fee entries are the platform's cost and
-- never count toward what an organizer is owed (tournament_payout_summary
-- leaves them out). organization_id is always the organizing organization,
-- even when a beneficiary is paid.
--
-- platform_fee_cents is our commission's share of an entry that moves a
-- player's money, signed like the entry (#1281). It can't be read off the
-- payment once part of a fee has gone back (returned_commission); the payment
-- keeps what was charged.
--
-- A gateway_fee points at what CHIP charged for (#1283, ADR 0047): the checkout,
-- the checkout refund (CHIP makes one for everyone refunded on a checkout and
-- charges for it once), the payout, the chargeback, or a bank account
-- verification. That last one belongs to an organization and to no tournament,
-- so its fee is the one entry without a tournament_id.
-- gateway_bank_account_id says which registration was charged: when CHIP no
-- longer has an account it is registered again under a new id, and that is a
-- new fee. A replaced account that was charged for is masked, not deleted.
-- =============================================================================

CREATE TYPE ledger_entry_type AS ENUM (
  'checkout', 'refund', 'payout', 'chargeback', 'chargeback_reversal', 'adjustment', 'gateway_fee'
);

CREATE TABLE ledger (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  type                ledger_entry_type NOT NULL,
  amount_cents        integer NOT NULL,
  platform_fee_cents  integer,
  currency            char(3) NOT NULL DEFAULT 'MYR',
  tournament_id       uuid,
  organization_id     uuid NOT NULL,
  checkout_attempt_id uuid,
  payment_id          bigint,
  refund_id           integer,
  checkout_refund_id  integer,
  payout_id           uuid,
  chargeback_id       integer,
  organization_bank_account_id uuid,
  gateway_bank_account_id bigint,
  manual_reference    text,
  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ledger_pkey PRIMARY KEY (id),
  CONSTRAINT ledger_chargeback_id_fkey FOREIGN KEY (chargeback_id)
    REFERENCES chargebacks(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE RESTRICT,
  CONSTRAINT ledger_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE RESTRICT,
  -- The account must be the organization's.
  CONSTRAINT ledger_organization_bank_account_id_organization_id_fkey
    FOREIGN KEY (organization_bank_account_id, organization_id)
    REFERENCES organization_bank_accounts(id, organization_id) ON DELETE RESTRICT,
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
    CHECK ((type = 'refund') = (refund_id IS NOT NULL)),
  CONSTRAINT chk_ledger_checkout_refund
    CHECK ((checkout_refund_id IS NULL) OR (type = 'gateway_fee')),
  CONSTRAINT chk_ledger_organization_bank_account
    CHECK (((organization_bank_account_id IS NULL) OR (type = 'gateway_fee'))
           AND ((organization_bank_account_id IS NULL) = (gateway_bank_account_id IS NULL))),
  CONSTRAINT chk_ledger_tournament
    CHECK ((tournament_id IS NULL) = (organization_bank_account_id IS NOT NULL)),
  CONSTRAINT chk_ledger_platform_fee
    CHECK (((type IN ('refund', 'chargeback', 'chargeback_reversal')) = (platform_fee_cents IS NOT NULL))
           AND ((platform_fee_cents IS NULL)
                OR ((platform_fee_cents::bigint * amount_cents >= 0)
                    AND (abs(platform_fee_cents) <= abs(amount_cents))))),
  CONSTRAINT chk_ledger_payout
    CHECK (((type <> 'payout') OR (payout_id IS NOT NULL))
           AND ((payout_id IS NULL) OR (type IN ('payout', 'gateway_fee')))),
  CONSTRAINT chk_ledger_chargeback
    CHECK (((type NOT IN ('chargeback', 'chargeback_reversal')) OR (chargeback_id IS NOT NULL))
           AND ((chargeback_id IS NULL) OR (type IN ('chargeback', 'chargeback_reversal', 'gateway_fee')))),
  -- A fee has exactly one source.
  CONSTRAINT chk_ledger_gateway_fee
    CHECK ((type <> 'gateway_fee')
           OR (num_nonnulls(checkout_attempt_id, checkout_refund_id, payout_id, chargeback_id,
                            organization_bank_account_id) = 1)),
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

-- One fee per source, and per registration of a bank account.
CREATE UNIQUE INDEX uq_ledger_gateway_fee
  ON ledger (checkout_attempt_id, checkout_refund_id, payout_id, chargeback_id,
             organization_bank_account_id, gateway_bank_account_id) NULLS NOT DISTINCT
  WHERE type = 'gateway_fee';
