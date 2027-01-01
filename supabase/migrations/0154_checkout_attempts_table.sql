-- =============================================================================
-- checkout_attempts (#1111)
-- One CHIP purchase covering one or more registrations in one tournament
-- (#506). Line items are payments rows (#1112); once paid, the money it
-- brought in is one checkout entry on ledger (#1119). CHIP settles the whole
-- purchase, so status lives here only: a paid line is a line of a paid
-- attempt.
-- payer_user_id is RESTRICT: a payer's transaction records are kept for 7
-- years. Account deletion sets it NULL itself first: at once on attempts
-- never paid, and on paid ones once the payer's latest paid attempt is 7
-- years old.
-- =============================================================================

CREATE TYPE payment_status AS ENUM ('pending', 'paid', 'failed');

CREATE TABLE checkout_attempts (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tournament_id     uuid NOT NULL,
  payer_user_id     uuid,
  status            payment_status NOT NULL DEFAULT 'pending',
  total_gross_cents integer NOT NULL,
  currency          char(3) NOT NULL DEFAULT 'MYR',
  gateway_transaction_id varchar(255),
  checkout_url      text,
  payment_method    varchar(50),
  due_at            timestamptz NOT NULL,
  paid_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT checkout_attempts_pkey PRIMARY KEY (id),
  CONSTRAINT checkout_attempts_payer_user_id_fkey FOREIGN KEY (payer_user_id)
    REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT checkout_attempts_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  CONSTRAINT chk_checkout_attempts_total_gross_cents CHECK (total_gross_cents >= 0),
  CONSTRAINT chk_checkout_attempts_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_checkout_attempts_paid_at CHECK ((status = 'paid') = (paid_at IS NOT NULL))
);

CREATE UNIQUE INDEX uq_checkout_attempts_gateway_transaction
  ON checkout_attempts (gateway_transaction_id)
  WHERE gateway_transaction_id IS NOT NULL;
