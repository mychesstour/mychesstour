# 0032. One checkout attempt per CHIP purchase

- Status: Accepted
- Date: 2026-12-06
- Issue: #506
- Update (2026-12-13): #958 dropped `registrations.registered_by`.
  `checkout_attempts.payer_user_id` is the only record of who registered whom.
- Update (2026-12-13): #957 dropped `payments.chip_transaction_id` and
  `payments.checkout_url`, with `chk_registration_purchase_on_attempt`. No
  payment type keeps a CHIP id on the ledger: each row's source row holds it.
- Update (2026-12-14): #1003 moved the seat hold and expiry from
  `registered_at` to the attempt's `due_at` (`start_checkout` no longer
  rewrites `registered_at`), and moved the three single-registration
  functions out of the schema into `supabase/tests/_helpers.sql`.
- Update (2026-12-31): #1282 renamed `checkout_attempts.chip_purchase_id` to
  `gateway_transaction_id`. It is the id this ADR calls the CHIP purchase id
  ([0048](0048-only-the-gateway-service-knows-chip.md)).

## Context

A guardian entering themselves and two dependents in one tournament had to
check out three times, with three CHIP redirects and three receipts (#714
shipped that as the fallback). #506 asks for one payment covering several
registrations.

Until now a `payments` row of type `registration` did three jobs at once:

1. **the CHIP purchase**: `chip_transaction_id`, `checkout_url`,
   `payment_method`;
2. **the attempt**: `pending → paid | failed`, superseded on a retry, rescued
   by a late `paid`;
3. **the line item**: the commission split, what a refund returns, what a
   payout counts.

With several participants per purchase, the first two belong to the purchase
and only the third stays per registration. The issue proposed moving the
CHIP columns off `payments` altogether, but `payments` is the ledger for
every money movement: refund rows store the CHIP refund id, payout and prize
rows store a `send_` instruction id, and prize funding rows store their
purchase id in the same column.

## Decision

- **`checkout_attempts`** holds the purchase and the attempt: tournament,
  payer, status, total, CHIP purchase id and link, payment method, `due_at`.
  Each `registration` payment is a line item on one attempt
  (`payments.checkout_attempt_id`). `chk_registration_payment_attempt` makes
  every registration row point at an attempt and no other row do so, and
  `chk_registration_purchase_on_attempt` keeps `chip_transaction_id` and
  `checkout_url` off registration rows, so the purchase is recorded in one
  place. Other payment types keep using those columns.
- **A cart covers one tournament.** One purchase never pays two organisers, so
  `tournament_payout_summary`, `refunds.registration_id`,
  `registrations.current_payment_id` and `compute_registration_amounts` are
  unchanged.
- **`start_checkout(payer, tournament, items)`** creates or resumes every
  registration in the cart and inserts one attempt with a line item each, all
  under the tournament row lock. It supersedes the pending attempts those
  registrations were on as a whole: the attempt and its pending lines become
  `failed`, a registration on it that the new cart leaves out is released
  (`cancelled_payment`, `checkout_superseded`), and the superseded CHIP
  purchase ids come back for the caller to cancel. It locks those attempts
  before the registrations, the order `settle_checkout_attempt` uses, so the
  two can't deadlock. Capacity is all or nothing: the insert trigger covers
  new rows and a final `count_taken_seats` covers resumed ones, and anything
  over the limit rolls the whole cart back.
- **`settle_checkout_attempt`** settles the purchase as a whole. The amount
  guard compares CHIP's total with the attempt's total, and real money still
  wins: a late `paid` confirms every registration on the attempt, whatever
  happened to them since. `newly_confirmed` lists every registration the call
  confirmed, and `notifyRegistrationsConfirmed` emails them together. The
  payer gets one email with every player's fee and the total. Anyone else who
  is told, such as a player with their own address or a guardian who didn't
  pay, gets one email with only the players it concerns (#1228, which replaced
  one email per registration on 2026-12-29).
- **A cart expires as a unit.** Every registration in a cart shares
  `registered_at` (one transaction), and `expire_stale_pending_payments`
  expires the siblings of any registration it expires. The 10-minute window
  stays keyed on `registered_at`, as the seat hold is.
- **The checkout route** takes `items: [{ fee_tier, participant_id? }]` (the
  old single-item body still works). Every item is checked first, and a cart
  with any problem is refused whole, listing each player's problem
  (`CART_INVALID`). A one-item request keeps its own error codes. While an
  attempt's link is live, the same cart gets the same link back and a
  different one is refused until it lapses, as the tier lock was. The CHIP
  purchase has one product line per player, and its `reference` is the
  attempt id. The return pages take `?checkout=<attempt id>` and show every
  player on it.
- **Refunds return one line** (replaced: since #1258 one refund returns every
  line being refunded, [ADR 0044](0044-one-chip-refund-per-checkout.md))**.** `claim_refund_fire` hands back the line's
  amount, the purchase total and what other refunds on that purchase already
  returned. `fireRefund` sends a partial refund when the line is less than the
  purchase, and the reconcile on a re-fire compares CHIP's refunded total
  with those numbers to tell whether this line was already refunded. The
  refund webhook matches a CHIP refund to its row by the CHIP refund id, then
  by amount among the open refunds on that purchase, then by the most recent
  fire.
- **Existing rows are backfilled** into one attempt each, with the payment's
  id as the attempt's id. A purchase created before this change carries the
  payment id as its `reference`, so the webhook's reference fallback still
  finds its attempt.
- `create_registration_with_payment`, `start_new_payment_attempt` and
  `settle_registration_payment` stay with their old arguments and results, as
  the one-registration forms of the new functions. The app calls the new
  functions; scripts and the SQL suites use the old ones, so those suites
  still check single checkouts through the new code.
- `registrations.registered_by` is still written, but
  `checkout_attempts.payer_user_id` records who registered whom, per attempt
  and next to the money. Nothing in the app reads `registered_by`, and a
  later migration drops it.

## Consequences

- The webhook, the return-page reconcile, expiry and refunds work on
  attempts. Anything new that reads a registration's CHIP purchase has to go
  through `payments.checkout_attempt_id`, because registration rows no longer
  carry it.
- A failure event on a shared purchase that has several refunds in flight
  can't say which one failed. The webhook gives it to the most recently fired
  refund, so a failure notice may name the wrong participant. The money is
  unaffected, and the stuck-refund list still shows every refund that hasn't
  settled.
- Two refunds of the same amount on the same purchase are interchangeable to
  the webhook. Each `payment.refunded` settles one of them, so both settle
  once both refunds arrive.
- `supabase/tests/checkout_attempts.sql` covers carts end to end; keep it in
  step with any change to the functions above.
