-- =============================================================================
-- chargebacks (#1113)
-- A payer's dispute that CHIP charged back (#916), one row per CHIP payment.
-- The organizer loses its share of each line charged back and the platform
-- its commission, as for a refund; once the organizer has been paid out,
-- the shortfall is what it owes back. An open one blocks payouts. Booked on
-- ledger (#1119): a chargeback entry per entry-fee line it covers, and a
-- chargeback_reversal entry per line if the dispute is won.
-- =============================================================================

CREATE TYPE chargeback_status AS ENUM ('open', 'reversed', 'lost');

CREATE TABLE chargebacks (
  id                       integer GENERATED ALWAYS AS IDENTITY,
  gateway_chargeback_id    varchar(255) NOT NULL,
  gateway_reversal_id      varchar(255),
  gateway_transaction_id   varchar(255) NOT NULL,
  tournament_id            uuid NOT NULL,
  checkout_attempt_id      uuid NOT NULL,
  amount_cents             integer NOT NULL,
  payment_method           varchar(50),
  status                   chargeback_status NOT NULL DEFAULT 'open',
  opened_at                timestamptz NOT NULL DEFAULT now(),
  resolved_at              timestamptz,
  resolved_by              uuid,

  CONSTRAINT chargebacks_pkey PRIMARY KEY (id),
  CONSTRAINT chargebacks_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE RESTRICT,
  CONSTRAINT chargebacks_resolved_by_fkey FOREIGN KEY (resolved_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chargebacks_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  CONSTRAINT uq_chargebacks_gateway_chargeback_id UNIQUE (gateway_chargeback_id),
  CONSTRAINT uq_chargebacks_gateway_reversal_id UNIQUE (gateway_reversal_id),
  CONSTRAINT chk_chargebacks_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_chargebacks_resolved_by CHECK ((resolved_by IS NULL) OR (resolved_at IS NOT NULL)),
  CONSTRAINT chk_chargebacks_resolved_shape CHECK ((status = 'open') = (resolved_at IS NULL))
);
