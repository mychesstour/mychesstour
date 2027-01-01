# 0009. Refund states and stuck refunds

- Status: Accepted
- Date: 2026-11-21
- Issue: #497, #675
- Update (2026-12-14): since #989 refunds have no status column, and a
  registration has at most one refund. `liveRefund` became `registrationRefund`.
- Update (2026-12-22): since #1072 the migrations are one file per table and
  step; `refund_fire_due` is in `0170_refunds_functions.sql`.
- Update (2026-12-30): since #1258 the timestamps are on `checkout_refunds`, the
  one refund we ask CHIP for per checkout
  ([ADR 0044](0044-one-chip-refund-per-checkout.md)). The states are the same.

## Context

Players and organizers both see where a refund is, on the server and in the
browser, so they need one definition of it. Refunds go through CHIP, whose
webhooks normally land within seconds but can fail or never arrive.

## Decision

`refundState` (`src/lib/refunds/state.ts`) is pure, so every view shares it:

- `refunded`: `settle_refund` booked it (`processed_at`); the money has left.
- `failed`: CHIP reported a failure (`failed_at`) and nothing has cleared
  since. The refund is still owed and stays pending for a retry.
- `processing`: queued or in flight with CHIP, nothing back yet.

`processed_at` wins over `failed_at`: a retry that clears after a failure is
refunded, and `failed_at` stays only as history. `registrationRefund` picks the
refund a registration shows; at most one refund exists per registration
(`uniq_refund_per_registration`).

A fired refund with no answer after `REFUND_STUCK_AFTER_MINUTES` (15, in
`src/lib/refunds/stuck-after.ts`) counts as stuck and may be fired again. A
refund CHIP reports failed waits that long too, because a failure webhook
can't be tied to the fire it belongs to (`refund_fire_due` in
`006_payment_functions.sql`). The constant lives in `lib` so the admin page
can show it without importing the server-side fire path.
`REFUND_STUCK_AFTER_INTERVAL` is the same value as a Postgres interval, for
`claim_refund_fire` and `list_stuck_refunds`.

## Consequences

- The fifteen minutes is one constant shared by the UI and the database calls.

See also [refund-flow](../wiki/refund-flow.md).

Update (2026-12-31): a registration can have several refunds now, each for part
of the entry fee (#1281, [ADR 0046](0046-refund-part-of-a-fee.md)), so
`uniq_refund_per_registration` is gone. `registrationRefunds` returns them all,
and each has one of the states above.
