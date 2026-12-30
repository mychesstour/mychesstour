# 0044. One CHIP refund per checkout

- Status: Accepted
- Date: 2026-12-30
- Issue: #1258

## Context

One payment can cover several players ([ADR 0032](0032-one-checkout-attempt-per-chip-purchase.md)).
Each player's refund was sent to CHIP on its own, so cancelling a tournament
asked CHIP for four partial refunds of one payment, and the payer got four
emails. CHIP's events don't say which player a refund is for. With several
players on the same fee, we could only guess which one an event was about.

## Decision

`checkout_refunds` is the refund we ask CHIP for. It holds the checkout, when it
was sent, when it failed or settled, and CHIP's id for it. A `refunds` row stays
per player, because the ledger, payouts, the organizer's page and My Tournaments
need each player's amount, and points at its `checkout_refunds` row.

- **It succeeds or fails as a whole.** `settle_refund` books one ledger entry per
  player in the transaction that settles it.
- **A trigger does the grouping.** `trg_refunds_attach` puts a new refund in its
  checkout's refund that hasn't been sent, or opens one. Everything that queues
  a refund is grouped the same way, and code added later can't forget to.
- **Events aren't kept apart.** If two events refund players of one checkout
  before the first refund is sent, they share it. That saves a CHIP call, and
  two partial refunds of one purchase at once are what is hard to tell apart.
- **The amount is worked out when it is sent.** `claim_refund_fire` adds up the
  players. One whose bank returned the money since is moved to a checkout refund
  of their own, unsent, so the rest still settle as a whole. If the dispute is
  won, that one is sent.
- **Events are matched on the CHIP refund id, then the exact total.** An amount
  that matches nothing is treated as a refund made in the CHIP dashboard, which
  books it or alerts the admins.

## Consequences

- One player's refund can't be retried alone. A retry refunds everybody in it.
- Players paid for in separate checkouts still get separate refunds and emails.
- `purchase.refund_failure` names no refund and no amount. If a purchase has two
  in flight, the failure goes to the one sent last.

See also [refund-flow](../wiki/refund-flow.md).
