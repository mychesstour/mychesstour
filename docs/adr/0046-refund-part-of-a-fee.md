# 0046. A refund can be for part of a fee

- Status: Accepted
- Date: 2026-12-31
- Issue: #1281

## Context

A refund had no amount. It was always for the whole of the entry fee it
returned, and a fee could be refunded once. When an organizer sets a fee too
high, the players should get the difference back and keep their places. Doing it
by hand in the CHIP dashboard left the ledger wrong, and a cancellation
afterwards would have found nothing to refund, or refunded too much.

## Decision

`refunds.amount_cents` says how much a refund returns, and a fee can have
several refunds.

- **They never exceed what was paid.** `trg_refunds_amount` checks it under the
  checkout's lock, for every writer.
- **"Everything that is left" is the default.** A refund queued without an amount
  is for the rest of the fee, and is skipped when nothing is left. Cancelling and
  new dates use that, so they return what a partial refund didn't, and running
  either twice still refunds a player once.
- **Our commission is worked out again on what the player ends up paying**, with
  the tournament's own rate and minimum, and the difference goes back with the
  refund. RM30 back on RM80 at 7% takes our RM5.60 down to RM3.50. The minimum is
  capped at what the player paid, so the organizer never owes us more than that.
- **The ledger records the commission of each entry** (`platform_fee_cents`).
  It can't be read off the payment any more, and the payment keeps what was
  charged at checkout.
- **Only a platform admin makes one** (`platform.refund.create`), with a reason
  the payer, the players and the organizer see. An organizer asks us.
- **Not while a payout is being sent.** After one has gone out, the organizer's
  balance has to cover their share of the refunds, or they pay back what is
  missing first, as for a cancellation.

## Consequences

- "Has this been refunded?" is the wrong question. Ask how much is left:
  `refundable_cents` in the database, `refundableCents` in the app.
- A player has to wait for one refund to finish before they can get another. This
  is what stops a double click refunding them twice.
- A partial refund made in the CHIP dashboard is recorded when its checkout has
  one paying player. With several, CHIP doesn't say whose it was, so the admins
  are alerted.
- A chargeback after a partial refund is booked for what is left of the fee.

See also [refund-flow](../wiki/refund-flow.md#refunding-part-of-a-fee-1281).
