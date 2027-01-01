# 0048. Only the gateway service knows CHIP

- Status: Accepted
- Date: 2026-12-31
- Issue: #1282

## Context

CHIP is our payment gateway, but we may not stay with it. Its name was in
columns, database functions, an enum value, API fields and services, and
checkout, refunds, payouts and the register page each called its client and
read its statuses themselves. Changing gateway would have meant changing all of
them, in the code that moves money.

## Decision

**Names say `gateway`.** Columns, functions, parameters, enum values, API
fields, variables, logs and comments use `gateway`: `gateway_transaction_id`,
`gateway_refund_id`, `gateway_payout_id` (`534_gateway_names.sql`). `chip` stays
only:

- in `src/services/chip/`, the client and its types;
- in the two webhook routes, `/api/v1/webhooks/chip` and
  `/api/v1/webhooks/chip/send`, which read CHIP's payloads and whose URLs are
  registered with CHIP;
- in the `CHIP_*` environment variables and the CHIP Send proxy;
- in text that tells someone which company it is: the payment pages, the admin
  pages, emails and alerts, the Privacy Policy and the Organizer Agreement;
- in documents about CHIP, and in migrations that had already run.

**The app calls `src/services/gateway`.** `purchases.ts` creates, reads, cancels
and refunds a purchase. `payouts.ts` reads the balance, registers a bank
account, sends a payout, asks for budget and lists transfers. CHIP is the only
implementation, so these are plain functions and not an interface with one
class behind it.

**CHIP's types and statuses don't leave it.** The service answers in cents and
in our own words: a purchase's `outcome` and `refund`, a payout's `outcome`.
`rawStatus` carries CHIP's own word for logs only, and nothing may branch on it.
A `GatewayError` has a `kind` that says what happened to the money:

| `kind`                 | Meaning                                                                      |
| ---------------------- | ---------------------------------------------------------------------------- |
| `insufficient_balance` | Nothing was sent. It waits for budget.                                       |
| `not_sent`             | Turned away before it was read (401, 403, 429). Nothing was sent.            |
| `unclear`              | It may have gone through (408, 5xx). Never treat it as failed.               |
| `refused`              | The gateway said no. Trying the same thing again won't help.                 |

An error that isn't from the gateway, such as a lost connection, is passed on
as it is and is as unclear as a 5xx.

**A lint rule keeps the boundary.** `no-restricted-imports` in
`eslint.config.mjs` refuses an import of `src/services/chip` from anywhere but
the service, the client and the webhook routes, tests included.

**Rows don't say which gateway they belong to, for now.** With one gateway the
answer is always CHIP. Add a `gateway` column when a second one is chosen, and
mark every existing row as CHIP: old payments still have to be refunded through
the gateway that took them.

## Consequences

- A second gateway is a second implementation behind `src/services/gateway`, a
  webhook route of its own, and that column. Checkout, refunds and payouts
  shouldn't have to change.
- Postgres doesn't rename a column inside a function body. A migration that
  renames one has to recreate every function that uses it, or the function
  fails the next time it runs.
- Audit rows from before the rename keep the old column names.
  `purge_account_audit_logs` keeps a purchase's id under both, and a later
  version of it has to as well.
- Payouts that failed before the rename keep `chip_send_<status>` at the start
  of `failure_reason`. New ones have `gateway_<status>`. Nothing reads either.
- Some of what the service returns still has CHIP's shape, such as a budget
  request that people approve by email. That can only be generalised once there
  is a second gateway to compare it with.

See also [0025](0025-chip-clients.md) for the CHIP client itself.
