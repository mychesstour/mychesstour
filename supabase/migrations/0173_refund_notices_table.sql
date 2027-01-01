-- =============================================================================
-- refund_notices (#1251)
-- What the payer of a refund has been told: one row per CHIP refund and outcome.
-- The payer of a cancelled or moved tournament gets one summary, once every
-- refund queued for them there has finished, or once the first to finish has
-- waited p_max_wait for the others. After that they are only emailed about a
-- refund whose outcome has changed. claim_refund_summary adds the rows under a
-- lock on the refunds before the email is sent, so CHIP's webhook and the refund
-- sweep can't both send the same one.
-- =============================================================================

CREATE TYPE refund_outcome AS ENUM ('processing', 'completed', 'failed');

CREATE TABLE refund_notices (
  checkout_refund_id integer        NOT NULL,
  outcome            refund_outcome NOT NULL,
  sent_at            timestamptz    NOT NULL DEFAULT now(),

  CONSTRAINT refund_notices_pkey PRIMARY KEY (checkout_refund_id, outcome),
  CONSTRAINT refund_notices_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE CASCADE
);
