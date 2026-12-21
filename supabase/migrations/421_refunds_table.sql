-- =============================================================================
-- refunds (#1114)
-- A refund of a registration (cancellation, reschedule, or done in the CHIP
-- dashboard); state is derived from the timestamps. Nobody requests a
-- refund, an event queues it: who caused it is on its source
-- (tournament_cancellation_requests.reviewed_by,
-- tournament_reschedule_responses.responded_by).
-- A refund is pinned to the line it refunds: payment_id is set when it is
-- queued, to the registration's paid entry-fee line, and the amount is that
-- line's gross_amount_cents (refund_amount_cents is dropped). The organizer
-- gives back the line's net and the platform its commission.
-- The commit-time check that processed_at matches a ledger refund entry
-- (trg_refunds_booked) comes with ledger (#1119).
-- =============================================================================

CREATE TYPE refund_reason AS ENUM ('tournament_cancelled', 'tournament_rescheduled', 'chip_dashboard');

CREATE TABLE refunds (
  id              integer GENERATED ALWAYS AS IDENTITY,
  registration_id uuid NOT NULL,
  payment_id      bigint NOT NULL,
  reason          refund_reason NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  chip_refund_id  varchar(255),
  processed_at    timestamptz,
  failed_at       timestamptz,
  last_fired_at   timestamptz,

  CONSTRAINT refunds_pkey PRIMARY KEY (id),
  CONSTRAINT refunds_registration_id_fkey FOREIGN KEY (registration_id)
    REFERENCES registrations(id) ON DELETE RESTRICT,
  -- The line must be the refunded registration's.
  CONSTRAINT refunds_payment_id_registration_id_fkey FOREIGN KEY (payment_id, registration_id)
    REFERENCES payments(id, registration_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_refunds_per_registration ON refunds (registration_id);
