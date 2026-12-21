-- =============================================================================
-- commission_rates (#1101)
-- Platform commission schedule (#856), per pricing plan (#1058). A plan's
-- terms at a moment, a rate and a minimum, come from the latest uncancelled
-- change for that plan effective by then (commission_rate_at). Commission on
-- a paid entry is max(min_cents, floor(amount × rate / 100)); a free entry
-- pays nothing. Written only by schedule_commission_change and
-- cancel_commission_change, which hold the rest of the rules: an increase
-- (rate or minimum) needs 28 days' notice, and one pending change per plan
-- ("pending" depends on now(), so an index can't enforce it).
-- The launch promotion is two changes an admin schedules on standard: down
-- to 5% at launch, back to 7% when it ends.
-- =============================================================================

CREATE TABLE commission_rates (
  id           smallint GENERATED ALWAYS AS IDENTITY,
  plan         pricing_plan NOT NULL,
  rate         numeric(4,2) NOT NULL,
  min_cents    integer NOT NULL,
  effective_at timestamptz NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_by uuid,
  cancelled_at timestamptz,

  CONSTRAINT commission_rates_pkey PRIMARY KEY (id),
  CONSTRAINT commission_rates_cancelled_by_fkey FOREIGN KEY (cancelled_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT commission_rates_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_commission_rates_cancelled_by
    CHECK ((cancelled_by IS NULL) OR (cancelled_at IS NOT NULL)),
  -- numeric(4,2) caps it at 99.99.
  CONSTRAINT chk_commission_rates_rate CHECK (rate >= 0),
  CONSTRAINT chk_commission_rates_min_cents CHECK (min_cents >= 0)
);

-- Seed: standard 7% and sports_body 5%, each with a 200 sen minimum.
INSERT INTO commission_rates (plan, rate, min_cents, effective_at) VALUES
  ('standard',    7, 200, now()),
  ('sports_body', 5, 200, now());
