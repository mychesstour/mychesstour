-- =============================================================================
-- checkout_refunds (#1258, ADR 0044)
-- The refund we ask CHIP for: one per checkout, for every player it refunds, so
-- one payment for four players is refunded once. It holds when the refund was
-- sent, failed and settled, and CHIP's id for it. A refunds row stays per
-- player, because the ledger, payouts, the organizer and the player need each
-- player's amount, and points at its checkout_refunds row.
--
-- The amount isn't stored. claim_refund_fire adds it up when the refund is sent,
-- so a line charged back after the refund was queued is left out.
-- =============================================================================

CREATE TABLE checkout_refunds (
  id                  integer GENERATED ALWAYS AS IDENTITY,
  checkout_attempt_id uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_fired_at       timestamptz,
  gateway_refund_id   varchar(255),
  failed_at           timestamptz,
  processed_at        timestamptz,

  CONSTRAINT checkout_refunds_pkey PRIMARY KEY (id),
  CONSTRAINT checkout_refunds_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE RESTRICT
);

CREATE INDEX idx_checkout_refunds_checkout_attempt ON checkout_refunds (checkout_attempt_id);
