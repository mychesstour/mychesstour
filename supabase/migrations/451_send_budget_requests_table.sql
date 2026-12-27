-- =============================================================================
-- send_budget_requests (#1117)
-- A request to move money from the platform's CHIP Collect settlement into
-- its CHIP Send balance (CHIP's "send limit"), so payouts can be sent; one
-- of the account's approvers approves it in CHIP. It tops up the platform's
-- balance, not one payout's, so it is its own row (was
-- payouts.chip_send_limit_id). One pending at a time, platform-wide: a
-- payout that comes up short while one is pending points at it and waits.
-- Each run records the outcome once (approved_at, or expired_at with CHIP's
-- expiry_reason); an expired request is replaced by a new row and the
-- payouts waiting on it move there. Read by platform admins only; written
-- only by the payout run through server-only functions.
-- =============================================================================

CREATE TABLE send_budget_requests (
  id                 integer GENERATED ALWAYS AS IDENTITY,
  chip_send_limit_id bigint NOT NULL,
  amount_cents       integer NOT NULL,
  approved_at        timestamptz,
  expired_at         timestamptz,
  expiry_reason      text,
  created_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT send_budget_requests_pkey PRIMARY KEY (id),
  CONSTRAINT chk_send_budget_requests_amount_positive CHECK (amount_cents > 0),
  -- A request ends one way.
  CONSTRAINT chk_send_budget_requests_outcome CHECK ((approved_at IS NULL) OR (expired_at IS NULL)),
  CONSTRAINT chk_send_budget_requests_expiry_reason
    CHECK ((expiry_reason IS NULL) OR (expired_at IS NOT NULL)),
  CONSTRAINT chk_send_budget_requests_approved_at
    CHECK ((approved_at IS NULL) OR (approved_at >= created_at)),
  CONSTRAINT chk_send_budget_requests_expired_at
    CHECK ((expired_at IS NULL) OR (expired_at >= created_at))
);

CREATE UNIQUE INDEX uq_send_budget_requests_chip_send_limit
  ON send_budget_requests (chip_send_limit_id);

-- One pending request, platform-wide.
CREATE UNIQUE INDEX uq_send_budget_requests_one_pending
  ON send_budget_requests ((true))
  WHERE (approved_at IS NULL) AND (expired_at IS NULL);
