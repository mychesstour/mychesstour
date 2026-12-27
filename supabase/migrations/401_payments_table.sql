-- =============================================================================
-- payments (#1112)
-- An entry-fee line: one row per participant in a checkout attempt (#506),
-- with the fee charged and its commission split. Only money paid to the
-- platform for entries is here; every movement of money into or out of the
-- platform's account is on ledger (#1119). A line has no state of its own:
-- a paid line is a line of a paid checkout attempt, and a refund or
-- chargeback adds refunds / ledger rows instead of changing it.
-- Also adds registrations.current_payment_id's foreign key, left out of
-- registrations (#1110), which comes first.
-- =============================================================================

CREATE TABLE payments (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  checkout_attempt_id uuid NOT NULL,
  registration_id     uuid NOT NULL,
  tournament_id       uuid NOT NULL,
  entry_fee_id        smallint NOT NULL,
  gross_amount_cents  integer NOT NULL,
  platform_fee_cents  integer NOT NULL,
  net_amount_cents    integer NOT NULL,

  CONSTRAINT payments_pkey PRIMARY KEY (id),
  CONSTRAINT payments_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE RESTRICT,
  CONSTRAINT payments_registration_id_fkey FOREIGN KEY (registration_id)
    REFERENCES registrations(id) ON DELETE RESTRICT,
  CONSTRAINT payments_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  -- The fee must be the same tournament's.
  CONSTRAINT payments_tournament_id_entry_fee_id_fkey FOREIGN KEY (tournament_id, entry_fee_id)
    REFERENCES tournament_entry_fees(tournament_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_payments_net_amount
    CHECK (net_amount_cents = (gross_amount_cents - platform_fee_cents))
);

-- The target of the same-registration foreign key from refunds.
CREATE UNIQUE INDEX uq_payments_id_registration ON payments (id, registration_id);

ALTER TABLE registrations
  ADD CONSTRAINT registrations_current_payment_id_fkey FOREIGN KEY (current_payment_id)
    REFERENCES payments(id) ON DELETE RESTRICT;
