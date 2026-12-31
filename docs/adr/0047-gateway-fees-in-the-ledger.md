# 0047. CHIP's fees are booked in the ledger

- Status: Accepted
- Date: 2026-12-31
- Issue: #1283

## Context

The ledger had an entry type for CHIP's fees, but nothing wrote one, so it never
matched the real CHIP balance and we couldn't see what the gateway costs. CHIP
names a fee in different places: on the Payment of a purchase or refund, in its
list of transfers for a payout, and only as a price list for a bank account
verification. Its docs don't say when a purchase's fee is filled in, how a
transfer is matched to a payout, or whether there is a fee for a chargeback.

## Decision

Every settled payment, refund and payout, and every bank account verification,
gets one `gateway_fee` entry with the amount CHIP gives.

- **A fee never holds anything up.** It is booked in the same transaction when
  CHIP's payload has it. If not, the source goes on a list,
  `pending_gateway_fees`, and a daily job asks again.
- **"Charged nothing" and "not known yet" are different.** No entry and no place
  on the list means CHIP charged nothing. A payment's or refund's fee of 0 is
  only believed 7 days after it settled, because CHIP may fill it in later. A 0
  in the transfer list or the price list is believed at once.
- **The job stops asking after 30 days** and logs how many are left, so an answer
  that never comes can't keep it busy forever.
- **One fee for each CHIP refund**, so the entry points at the checkout refund and
  not at one of its players' refunds.
- **A payout's transfer is matched by amount and time.** CHIP's list has no
  payout reference. When several transfers fit, the fee is booked only if they
  all cost the same.
- **A verification's fee has no tournament.** It is the only entry without one.
  It is keyed by CHIP's id for the account as well, so an account registered
  again under a new id can be charged again.
- **A bank account that was charged for is masked when it is replaced**, not
  deleted, like one that was paid out to.

## Consequences

- The ledger can be compared with the CHIP balance. Fees stay our cost: they
  don't change an organizer's balance, and organizers can't see them.
- CHIP documents no way to look up a refund, so a refund's fee can only come
  from CHIP's answer or webhook. One that never names a fee ends up in the
  30-day count.
- A verification is booked at the listed price. If CHIP doesn't charge for a
  rejected account, or charges for a repeat under the same id, the ledger is off
  by that much until CHIP confirms how it bills.
- Chargebacks have no fee entry until CHIP says it charges for them. The ledger
  already allows one.

See also [payment-flow](../wiki/payment-flow.md#chips-fees-1283).
