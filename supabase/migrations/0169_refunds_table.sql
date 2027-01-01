-- =============================================================================
-- refunds (#1114)
-- A refund of a registration (cancellation, reschedule, a second payment for
-- the same entry, part of a fee given back, or done in the CHIP dashboard), one
-- row per player. When it was sent, failed and settled is on its
-- checkout_refunds row, the refund CHIP makes for the whole checkout. Nobody
-- requests a refund, an event queues it: who caused it is on its source
-- (tournament_cancellation_requests.reviewed_by,
-- tournament_reschedule_responses.responded_by).
-- A refund is pinned to the line it refunds: payment_id is set when it is
-- queued, to a paid entry-fee line of the registration (its current one, or
-- with 'duplicate_payment' the extra one). amount_cents says how much goes back,
-- and a line can have several refunds that together never exceed what was paid
-- (trg_refunds_amount; #1281, ADR 0046). The organizer gives back its share and
-- the platform its commission (returned_commission).
-- 'overcharged' is a platform admin giving part of a fee back to a player who
-- keeps their place: created_by is the admin and note the reason they gave.
-- The commit-time check that processed_at matches a ledger refund entry
-- (trg_refunds_booked) comes with ledger (#1119).
-- =============================================================================

CREATE TYPE refund_reason AS ENUM ('tournament_cancelled', 'tournament_rescheduled', 'gateway_dashboard', 'duplicate_payment', 'overcharged');

CREATE TABLE refunds (
  id                 integer GENERATED ALWAYS AS IDENTITY,
  checkout_refund_id integer NOT NULL,
  registration_id    uuid NOT NULL,
  payment_id         bigint NOT NULL,
  amount_cents       integer NOT NULL,
  reason             refund_reason NOT NULL,
  note               text,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT refunds_pkey PRIMARY KEY (id),
  CONSTRAINT refunds_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE RESTRICT,
  CONSTRAINT refunds_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT refunds_registration_id_fkey FOREIGN KEY (registration_id)
    REFERENCES registrations(id) ON DELETE RESTRICT,
  -- The line must be the refunded registration's.
  CONSTRAINT refunds_payment_id_registration_id_fkey FOREIGN KEY (payment_id, registration_id)
    REFERENCES payments(id, registration_id) ON DELETE RESTRICT,
  CONSTRAINT chk_refunds_amount CHECK (amount_cents > 0),
  CONSTRAINT chk_refunds_note
    CHECK (((reason = 'overcharged') = (note IS NOT NULL))
           AND ((note IS NULL) OR ((btrim(note) <> '') AND (char_length(note) <= 300))))
);

CREATE INDEX idx_refunds_checkout_refund ON refunds (checkout_refund_id);
CREATE INDEX idx_refunds_payment ON refunds (payment_id);
CREATE INDEX idx_refunds_created_by ON refunds (created_by) WHERE created_by IS NOT NULL;
