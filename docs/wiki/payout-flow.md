# Payout flow (organizer disbursement)

How an organization receives its tournament revenue through **CHIP Send**. As in the [payment](./payment-flow.md) and [refund](./refund-flow.md) flows, money state is enforced in Postgres (SECURITY DEFINER functions + row locks), network calls happen outside those transactions, and settlement is idempotent so the synchronous response and the webhook can't double-book.

Scope: the payout machine and the admin trigger (#520), early payouts and their review (#521), the automatic sweep and its reconcilers (#522). Platform-managed prizes (#523) reuse this machinery and are documented in [prize-flow.md](./prize-flow.md).

## What is owed

`tournament_payout_summary` is a pure ledger projection:

```
net_payout_cents = (net_registration - net_refunded) - total_payouts
```

Prizes are not in it: organizers pay their winners off-platform ([prize-flow.md](./prize-flow.md)).

The view only subtracts **paid** payouts. How much may leave right now is `available_payout_cents(tournament, exclude_payout)`, which also subtracts payouts in flight. Every call site uses it. It closes the window in which two payouts could both see the same money.

## The flow

**The row** (`payouts`, `461_payouts_table.sql`, #1118) is one transfer: the tournament, the recipient (`recipient_org_id`, the organizing org or an accepted beneficiary) and the verified bank account snapshotted at queue time (`recipient_org_bank_acc_id`, a composite foreign key so it can only be that organization's account), `amount_cents`, `status` (`pending`, `processing`, `paid`, `failed`), `requested_by` (NULL for the daily run), the CHIP send instruction, `chip_receipt_url`, `failure_reason`, `sent_at` (the claim) and `processed_at` (settled). An early transfer carries `early_payout_request_id`; an automatic one doesn't, which is the only difference between the two (`payouts` has no `kind` or approval of its own any more: the review is on the [request](#early-payouts)). A payout parked on budget points at the CHIP Send budget request it waits on (`send_budget_request_id`). A failed row is linked to its retry through `superseded_by`. Staff with `payout.read` on the organizing org or the recipient, and admins with `platform.payout.read`, can read payouts; no client writes one. `supabase/tests/payouts.sql` covers the functions, the checks and the reads.

1. **Queue.** `queue_payout` locks the tournament, refuses if anything is in the way (below), checks the requested amount against what is available, resolves the recipient and its verified bank account, and inserts the row. An omitted amount means everything available; an explicit one above that is refused, not reduced. A live automatic payout already there means it returns NULL. This row is what reserves the money.
2. **Send.** `executePayout` (`src/services/payouts/execute.ts`) re-checks blocks and the bank account, re-clamps the amount and checks the balance. Then `claim_payout_send` re-checks the blocks **under the tournament lock** and marks the row `processing`, and only then is the send instruction created, with `reference` = the payout id. It never throws, and a re-run is always safe (see [Claims and retries](#claims-and-retries)).
3. **Settle.** `settle_payout` books one `payout` entry on the [ledger](./payment-flow.md#the-ledger) for what CHIP says left (the only record of the settled amount), which drains `net_payout_cents`, marks the payout `paid` in the same transaction (`trg_payouts_booked` checks at commit that a payout is paid exactly when an entry points at it), and sends the "payout processed" email. It is reached from the synchronous response or the webhook (`webhooks/chip/send`), whichever comes first. The other is a no-op on `processed_at`.

What can stop a payout:

| Check | Where | Result |
|---|---|---|
| Tournament cancelled | queue, send | Refused at queue. Terminal at send. |
| Cancellation pending, or a refund not yet settled | queue, send | Refused at queue. Held `pending` at send. |
| Recipient not approved, stale agreement, bank account not verified | queue, nominate, accept | Refused. |
| Bank account replaced since queueing | send | Terminal. The retry uses the new account. |
| Tournament not ended yet (`tournament_end_instant` in the future) | queue | Refused (`tournament_not_ended`), and the admin's candidate list gives the same reason. Money before the end goes out as an [early payout](#early-payouts-521). |
| Requested amount above what is available | queue | Refused, before the recipient is checked. |
| Less than `MIN_PAYOUT_CENTS` available | queue, send | Refused at queue. Terminal at send. |
| CHIP Send balance below payout + fee | send | Budget requested, held `pending`, platform admins emailed. |

## Claims and retries

The claim closes a race. Without it, a cancellation approved after `executePayout`'s block check but before CHIP is called would queue refunds while the transfer still went out. `claim_payout_send` and `review_tournament_cancellation` both lock the tournament, so one of them always sees the other: the claim refuses a cancelled or cancelling tournament, or the cancellation refuses a `processing` payout.

`processing` with no `chip_send_instruction_id` means **claimed, and CHIP may or may not have the instruction**. What happens after a failed send:

| CHIP's answer | Row left | Why |
|---|---|---|
| Insufficient balance; 401; 429 | `pending` (claim released) | CHIP certainly created nothing |
| 408, 5xx, network failure | `processing`, no instruction | The request may have landed |
| Other 4xx | `failed` | Terminal |

A re-run of a claimed row checks nothing and sends the same reference again, on the assumption that CHIP then returns the existing instruction if there is one. CHIP requires instruction references to be unique but doesn't document the answer to a repeat, so this is [unverified](./chip-api.md#open-question-repeated-send-instruction-references). The claim was the commitment point.

The [daily run](#the-daily-run) re-runs these rows on its own: every `pending` payout each day, and a claimed one once it has been `processing` for `PAYOUT_STUCK_HOURS`. An admin needn't wait for it: **Retry send** on `/admin/payouts` or the review page (`POST /api/v1/admin/payouts/[id]/send`, by payout id) does the same for any payout that is `pending` or claimed without an instruction (`canResend`). A **failed** early transfer is retried by queueing it again under its request (see [Early payouts](#early-payouts)).

## Who the account belongs to

CHIP Send's verification (`POST /send/bank_accounts`) checks only that the account number exists at the bank (#551). It doesn't compare the holder name we send. It answers with the holder name the bank has instead. In the sandbox nothing is checked, and every account comes back `verified` except an account number ending in `0000`, which comes back `rejected`. So a `verified` answer alone doesn't prove who owns the account, and we check that ourselves (#374, [ADR 0026](../adr/0026-payout-accounts-are-matched-by-holder-name.md)):

1. **The expected name.** For an organization this is its **registered name**: the name on its registration (SSM, ROS or the Sports Commissioner), an institution's official name, or for an independent organizer the name on their identity document. The organizer gives it at application (`registered_name` on the latest `organization_applications` row), and the admin checks it against the KYB documents before approving. Applications are append-only, so it can't be edited after approval. For a player it's the account holder they gave.
2. **The match.** `settleBankAccountVerification` compares CHIP's name with the expected name (`holderNamesMatch`, `src/services/payouts/holder-name.ts`) and records both the bank's name (`chip_bank_holder_name`) and the verdict through `settle_bank_account_verification`, which stamps `checked_at` with every verdict. The comparison ignores case, punctuation, `BIN`/`BINTI`/`A/L`/`A/P`, honorifics, `SDN. BHD.` spellings and word order, and accepts a long name the bank truncated.
3. **A mismatch isn't payable.** A verified account whose name doesn't match, or comes back with no name, becomes `name_mismatch`. Every payout and prize check requires `verified`, so nothing is sent to it. The owner isn't emailed yet. Their settings page says the account is under review and shows the bank's name. The organization dashboard (`BankAccountNotice`) warns that payouts are on hold while the team reviews the account, and that it should be changed if it isn't in the organization's name. The notice names neither the bank's holder nor the registered name, because the dashboard is open to every member and the bank details need `bank_account.manage` (#694).

The dashboard notice has one state per account status, plus one for no account. Only "no account", `rejected` and `name_mismatch` ask the organizer to act. `pending` says nothing is needed, so the warnings aren't mistaken for routine noise, and `verified` shows nothing. `BankAccountNotice` switches over the shared `BankAccountStatus` (`src/services/payouts/bank-account.ts`) with no default case, so a new status fails the build until the dashboard handles it.
4. **An admin decides.** `/admin/bank-accounts` lists every account under review, with the expected name, the submitted holder and the bank's name side by side. The admin confirms the account (`verified`) or rejects it (`rejected`), with a note either way (`review_bank_account_name`, `PATCH /api/v1/admin/bank-accounts/[id]`). The reviewer, time and note stay on the row and in its audit trail. A rejection sends the existing "couldn't verify" email with the note as its reason. The application, payout review and prize pages show the bank's name and whether it matches, with a link to the queue. Only an owner's active account is listed, so each owner has at most one waiting: saving new details takes the old account off the queue, whatever the new one's verdict, and `review_bank_account_name` refuses a superseded account with `SUPERSEDED` (#704).

Accounts verified before #374 keep their status. Their bank name shows as "not recorded".

**Replacing an account (#1097).** `set_organization_bank_account` (`PUT /api/v1/organizations/[orgId]/bank-account`, `bank_account.replace`) deactivates the current row and inserts the new one as `pending`. The old row is then deleted, or, when a payout points at it, its number is masked to `****` and the last 4 digits with `redacted_at` set, so a full account number is only ever kept for the current account. A save that changes nothing keeps the row and its verdict, unless it was `rejected`. A CHIP verdict that arrives after the account was replaced, or deleted, is ignored (`already_processed`, `is_active: false`), so the webhook acknowledges it instead of retrying.

**Unverified organization accounts (#554).** `/admin/bank-accounts` opens with every approved organization whose active account isn't `verified`, oldest first (`loadUnverifiedBankAccounts`, `src/services/payouts/unverified.ts`). Each row shows the bank, the last 4 digits, how long it has waited, and its state: not yet registered with CHIP, registered and waiting for a verdict, rejected with CHIP's reason, or waiting for a name review. The organization's application page (`/admin/applications/[id]`) shows the same for its newest account, plus the date CHIP verified it. A `pending` account has a **Register with CHIP** or **Check with CHIP** button (`POST /api/v1/admin/bank-accounts/[id]/register`). It runs the same registration as the daily run (looking the account up if CHIP already has it), refuses an account that isn't active and pending or whose organization isn't approved, and shows CHIP's answer. A refusal for want of balance tells the admin to top up instead of emailing every admin again. Nothing here shows more than the last 4 digits.

**For the CHIP Send compliance review (#381, section 5):** bank account ownership is verified before any payout. CHIP Send confirms the account exists and returns the holder name held by the bank. We match that name against the recipient's verified identity: an organization's registered name, checked by an admin against its SSM/ROS registration or identity document during KYB review, or the player's own name. An account whose name doesn't match can't be paid until an admin has reviewed it and recorded why it was confirmed or rejected.

## The daily run

A GitHub Actions schedule (`.github/workflows/organizer-payouts.yml`, 01:00 UTC = 09:00 MYT) POSTs `/api/v1/cron/payouts` with the shared `CRON_SECRET`, as the FIDE ratings job does. Like the refund sweep (`cancellation-refunds.yml`, every 5 minutes) and the FIDE job, it is a GitHub Actions schedule: there is no `pg_cron` and no platform cron. The route runs four passes, in this order.

**First, the CHIP Send balance (#552)** (`checkChipSendBalance`, `src/services/payouts/balance.ts`). Every new or changed bank account costs CHIP's `account_verification_fee`, taken from the Send balance, and with too little CHIP refuses the registration ("Balance not enough"), so every approval and bank-details change would stay `pending` without anyone knowing. The run reads `GET /send/accounts` and emails every platform admin (`send_balance_low`) if the MYR balance is below what the next `LOW_BALANCE_VERIFICATIONS` (20) verifications and everything waiting to go out need: approved `pending` payouts, plus `CHIP_SEND_FEE_CENTS` each. It runs daily, so the alert repeats each morning until the balance is topped up. The response reports it as `balance` (`balance_cents`, `threshold_cents`, `low`).

**Then pending bank accounts** (`registerPendingBankAccounts`, `src/services/payouts/bank-account.ts`). An organization's bank account is registered with CHIP Send once the organization is approved: by the approval itself, or by the organizer's save if it is already approved. Both register after the response (#555), so a slow CHIP never holds up the admin or the organizer. An account can be left `pending` with no verdict in three ways: the registration fails or is cut short (no `chip_bank_account_id`); CHIP answers on the spot but `settle_bank_account_verification` fails after the id was saved; or CHIP's verdict webhook never arrives. This pass reconciles every active, `pending` account of an approved organization, skipping any created in the last `BANK_REGISTRATION_GRACE_MINUTES` (15) so it doesn't race the request still registering it. An account never registered (no `chip_bank_account_id`) is registered; CHIP dedupes on our `reference` (the row id), so a repeat is harmless. An account CHIP already has is **looked up, not registered again** (#553): `GET /send/bank_accounts/{id}` returns its current status, so a verdict CHIP has reached is settled from that answer, an account still being verified (`received`, `pending`, `reviewing`) stays `pending` with nothing written, and only a 404 (CHIP no longer has it) registers it afresh. A looked-up account whose `reference` isn't our row is refused and logged, never settled. The lookup is under CHIP's general 300-per-5-minutes limit rather than the 60 for registrations, and can't incur a second verification fee. The same applies when a prize retry registers a winner's account (`registerPlayerBankAccount`). Overlapping is harmless: the settle RPC keeps the first verdict. It runs first so an account CHIP verifies on the spot can be paid by this run's sweep. Every failure is logged with the bank account id.

**Then the three payout passes** from `src/services/payouts/sweep.ts`:

1. **Stuck payouts.** Anything `processing` for more than `PAYOUT_STUCK_HOURS` (24). With an instruction id, the single-instruction `GET /send/send_instructions/{id}` decides: completed or failed is settled exactly as the webhook would settle it, and anything else is left alone. Never the list endpoint, which CHIP caches for an hour. Claimed with no instruction, it is resumed through `executePayout`, which sends the same reference again. Without this pass a dropped webhook would leave a payout `processing` forever, still reserving its money.
2. **Pending payouts.** Every unsettled `pending` payout goes back through `executePayout`. That sends a payout parked on budget once the allocation has been approved and the balance has landed, without emailing approvers again while it is still waiting, and re-checks a payout held by a block or a lapsed recipient.
3. **The sweep.** `list_payable_tournaments(PAYOUT_HOLD_DAYS, MIN_PAYOUT_CENTS)` returns every tournament due an automatic payout. Each is queued (`queue_payout`, no request, no amount, no requester) and sent, `PAYOUT_CONCURRENCY` at a time. The sweep runs last so a payout it parks on budget isn't retried straight away.

Per-payout failures are counted and the run moves on. The response gives each payout pass's counts in `executePayout`'s terms (`sent`, `paid`, `failed`, `awaiting_budget`, `blocked`, `skipped`, `error`), plus `swept` and `queued` for the sweep, and `bankAccounts` in registration terms (`checked`, `verified`, `rejected`, `name_mismatch`, `pending`, `skipped`, `insufficient_balance`, `error`). A pass that can't load its work list makes the run a 500, so the scheduled job shows as failed, but the other passes still run.

**Last, the winner reminders** (`src/services/prizes/winner-reminders.ts`), reported as `winnerReminders`. See [prize-flow.md](./prize-flow.md#reminding-the-organizer-832).

**When a tournament is due.** `tournament_end_instant` is local midnight after `end_date` in the tournament's own `timezone`, as an absolute instant: `(end_date + 1)::timestamp AT TIME ZONE timezone`. A tournament is payable once that plus three days has passed, so a GMT+9 venue is paid an hour before a GMT+8 one with the same end date. It is one instant comparison: no calendar date crosses from Node, and `current_date` (the server's UTC date) is never used. Since #524 the last schedule item's `ends_at` comes first, but only when it falls on the final day (or exactly at the midnight closing it); schedule times are wall-clock times at the venue (#1105), so the comparison is on wall clocks and the result is read `AT TIME ZONE timezone` once. A schedule that doesn't reach the last day (none at all, items a shorter reschedule pushed past the end, or a longer tournament whose new days have no items) leaves the midnight fallback in place, so a stale schedule can only delay a payout, never bring it forward.

**What the sweep lists.** Published; past its end instant plus the hold; no cancellation under review or refund unsettled (`tournament_payout_block_reason`); recipient payable (`payout_recipient_problem`); no payout of either kind in flight, a rejected early request aside; at least the minimum available. These are the rules `queue_payout` applies, so a listed tournament is one it accepts unless something changed in between, which it refuses itself. A tournament left off because its recipient can't be paid still shows on the admin candidates list with the reason.

**Top-ups (#915).** A tournament may have any number of automatic payouts over time, never two in progress at once. Whatever is left after a paid one (an admin paid part of the balance by hand, or a registration settled after the payout) is listed again by the next run if it is at least `MIN_PAYOUT_CENTS`, and paid as another automatic payout. An admin can also pay it straight away from `/admin/payouts`, where the tournament shows as a candidate again. `uq_payouts_automatic_per_tournament` covers only payouts in progress (`pending`, `processing`), and `queue_payout` returns NULL while one is, so the sweep and an admin acting together queue one top-up, not two (`supabase/tests/automatic_payout_race.sql`). A fully paid tournament has nothing available, so it is never listed. A failed attempt is still linked (`superseded_by`) to the next payout queued, its retry.

**Re-running is always safe**, on four independent layers: `queue_payout`'s `ON CONFLICT DO NOTHING` (against payouts in progress), the sweep's in-flight filter, CHIP's `reference` uniqueness ([unverified](./chip-api.md#open-question-repeated-send-instruction-references) for send instructions), and `settle_payout`'s `processed_at` no-op.

## Early payouts

An organization owner can ask for part of a tournament's revenue before it ends, from `/my/organizations/[orgId]/payouts` (`POST /api/v1/organizations/[orgId]/payouts`). A platform admin approves or rejects it at `/admin/payouts/[id]` (`PATCH /api/v1/admin/payouts/[id]`), where `[id]` is the request's integer id.

```
ceiling = FLOOR(net_revenue * 50 / 100)            EARLY_PAYOUT_MAX_PCT
cap     = LEAST(available, ceiling - committed)    early_payout_cap
```

`committed` is every early payout request awaiting review or approved (what its transfer paid, once paid). The review page lays this arithmetic out line by line.

**The request is its own row** (`early_payout_requests`, `441_early_payout_requests_table.sql`, #1116; it was the `kind = 'early'` rows of `payouts`): an integer `id`, the tournament, `request_seq`, `amount_cents`, the organizer's `reason`, `status` (`approval_status`: `pending`, `approved`, `rejected`), `requested_by` / `requested_at` and the review (`reviewed_by`, `reviewed_at`, `review_note`, required on a rejection). Only an approved request gets a `payouts` row, the transfer, which points back at it through `early_payout_request_id`; a transfer may not be larger than the approved amount (`trg_payouts_early_request`). Organization staff with `payout.read` and admins with `platform.payout.read` can read requests; no client writes one.

1. **Request.** `request_early_payout` locks the tournament, checks `payout.request` itself, and refuses with `EARLY_PAYOUT_NOT_ALLOWED: <code>` from `early_payout_problem` (below), or an amount over the cap or under the minimum. The request is `status='pending'` and **reserves its amount at once**: `available_payout_cents` counts it. Every platform admin is emailed.
2. **Review.** `review_payout_request(p_request_id, p_reviewer_id, p_action, p_review_note)` locks the tournament, then the request. Reject records the note (shown to the organizer) and frees the money; an approval may carry a note too. Approve **re-runs every check**, since days may have passed, and re-snapshots the bank account in case the organizer replaced it. It only sets the request's `status='approved'` and writes its transfer, and returns the request with the transfer's `payout_id`: no money moves in that transaction.
3. **Send.** The route then calls `executePayout`, exactly as for an automatic payout, and returns its outcome. The organization is emailed the decision first, then the usual processed/failed email once it settles. Both go out after the response; `inOrderAfterResponse` keeps that order when CHIP settles the transfer synchronously.

What `early_payout_problem` refuses, in order: tournament cancelled or not published; **a beneficiary nominated** (third-party payouts are final-only, since the organizing org would owe any claw-back); a cancellation or refund pending; the organization not eligible to be paid; both requests used (a request not rejected holds its slot, even after a failed transfer); another request awaiting review or an earlier request's transfer pending or processing; less than `MIN_PAYOUT_CENTS` payable early. The organizer's dashboard shows the same reason before they ask. Registration may still be open: since #663 an early payout can be requested before entries close, and the cap and claw-back carry the risk.

**Two per tournament.** `request_seq` (1 or 2) carries the limit, and `uq_early_payout_requests_seq` backs it. A request that isn't rejected holds its slot: a **rejected** one moved no money, so a typo doesn't cost the organizer a request. A **failed transfer** is retried under the same request: **Retry send** on a failed early transfer calls `POST /api/v1/admin/payouts` with `early_payout_request_id`, and `queue_payout(..., p_early_payout_request_id)` (`platform.payout.queue`) writes a new `payouts` row for the request's amount and links the failed one to it through `superseded_by`, so the request keeps its slot. It refuses a request that isn't approved (`request_not_approved`) and one whose transfer is paid or still live (`request_already_paid_or_in_flight`); `uq_payouts_per_early_request` allows one transfer per request that hasn't failed. **One in flight**: `uq_early_payout_requests_one_pending` allows one request awaiting review, and `early_payout_problem` refuses a new one while an earlier request's transfer is pending or processing (`early_payout_in_flight`). `supabase/tests/early_payout_requests.sql` covers the slots, what is in flight and the refusals; `supabase/tests/payouts.sql` covers filing, review and the retry.

## Cancellation after a payout

Cancelling refunds every confirmed player their full **gross** from the Collect balance, but money already sent to the organizer has left through CHIP Send and there is no automated claw-back. So `review_tournament_cancellation` refuses approval (`CANCELLATION_BLOCKED_BY_PAYOUT`, a 409 that names the shortfall) once an organizer payout has been **paid**, or while one is **being sent** (claimed or out with CHIP). A payout approved but not yet claimed doesn't block it: its claim refuses, and `executePayout` fails it on the cancelled tournament. The shortfall is what the refunds, those already waiting included, need beyond what the platform still holds: gross collected, less refunds, chargebacks and paid payouts, plus anything the organizer has paid back. Approval goes through once that reaches zero.

### Recording a repayment (#991)

When an organizer pays money back (a payout returned so a cancellation's refunds can go out, or a chargeback shortfall), book it as an **adjustment**: a positive `adjustment` entry on the ledger against the tournament's organizing organization, with the bank or transfer reference in `manual_reference`. `tournament_payout_summary.total_adjustment_cents` sums these entries, and `net_payout_cents` adds them, so a negative balance after a chargeback climbs back to zero.

Write it only through `record_payout_adjustment`, never by hand. It is server-only (service role), refuses anyone without `platform.payout.adjust`, and the audit log names the admin:

```sql
SELECT record_payout_adjustment(
  '<tournament id>',
  400000,               -- cents received, positive
  'MBB 2027-01-05 TRX123',  -- the bank or transfer reference
  '<admin users.id>'
);
```

1. Confirm the money is in the platform's account, and that the amount matches the bank statement.
2. Record it as above. It returns the entry's `ledger_id`. Errors: `ADJUSTMENT_FORBIDDEN` (no `platform.payout.adjust`), `ADJUSTMENT_AMOUNT_INVALID`, `ADJUSTMENT_REFERENCE_REQUIRED`.
3. For a blocked cancellation, approve it again from the admin page. A partial repayment leaves it blocked, and the 409 names what is still short.

## Chargebacks (#916)

When a payer disputes a payment with their bank, CHIP takes the money back out of the Collect balance and sends `payment.charged_back`; a dispute decided for us sends `payment.chargeback_reversed`. The webhook routes both before the refund and payment paths (`chipChargebackEvent`, `src/services/chargebacks/chargebacks.ts`) and records them with `record_chargeback` / `record_chargeback_reversal` (`473_ledger_functions.sql`, #1119). An event it can't attribute (no payment id, no `related_to` purchase, no amount) is logged as an error and acknowledged; a database error is a 500 so CHIP redelivers.

**Booking.** One `chargebacks` row per CHIP Payment (`chip_payment_id` is unique, so a redelivery is a no-op; the row's `id` is an integer, and its status is `chargeback_status`: `open` → `reversed` | `lost`), linked to the original checkout attempt through `related_to`. On an attempt the amount is matched the way a [CHIP dashboard refund](./refund-flow.md#refunds-made-in-the-chip-dashboard-498) is: all the attempt's paid lines not refunded or already charged back, or exactly one of them (the earliest). Each matched line gets a `chargeback` entry on the ledger for the line's gross (negative), pointing at the line (`payment_id`) and the dispute (`chargeback_id`); `uq_ledger_chargeback_line` books a line once per dispute. An amount that matches nothing is still recorded, open, and books nothing: the admin corrects the ledger by hand.

**The organizer bears the loss** (Organizer Agreement §8, §12). `tournament_payout_summary` takes registration chargebacks off `net_collected_cents`, `effective_platform_fee_cents`, `net_revenue_cents` and `net_payout_cents`, exactly as a paid refund: the organizer loses the line's net and MCT its commission. If the organizer has already been paid, `net_payout_cents` goes negative. That is the repayable shortfall: `available_payout_cents` stays 0, any later revenue on the tournament nets against it first, and anything beyond that is recovered by hand, as after a cancellation.

**An open chargeback holds payouts.** `tournament_payout_block_reason` returns `chargeback_open` while a registration chargeback is open, so the sweep skips the tournament, `queue_payout` and claims refuse, and early payouts are refused. CHIP sends no event when a dispute is lost, so an admin closes it as lost from `/admin/chargebacks` (`POST /api/v1/admin/chargebacks/[id]/close`, an integer id; `close_chargeback(id, admin_id)`, which needs `platform.chargeback.close` and stamps `resolved_at` / `resolved_by`); the booked loss stands and the block lifts. A reversal sets the chargeback `reversed` and books a `chargeback_reversal` entry for each line it charged back (the same amount, positive), which puts the money back in every figure; if the organizer was short, what is now available is paid by the next run as a [top-up](#the-daily-run). CHIP's documentation doesn't say whether the reversal carries the chargeback's own Payment id or a new one, so it matches either, then falls back to the one unreversed chargeback on the purchase.

**The registration stays confirmed, but the player isn't eligible to play.** A chargeback isn't a refund (#592 doesn't cover it), so the registration stays as the record of what was paid. It keeps its seat while the dispute is open, in case we win; closing the dispute as lost frees the seat (`count_taken_seats`, `get_participant_counts`), and a reversal after that takes it back, even past the maximum. `charged_back_registrations` (`383_registrations_functions.sql`) lists the players whose fee was charged back and hasn't come back: open or lost, until a reversal. The participant list marks them **Not eligible** for the organizer and platform admins and leaves them out of the confirmed count, the export says `Not eligible (chargeback)`, the public starting rank leaves them out, and they can't be recorded as a winner. A chargeback that matched no line marks nobody. The players are listed against it on `/admin/chargebacks` and in a Chargebacks section on the tournament's manage page, which also says what the organizer owes back. The section is shown to organization staff with `chargeback.read` (and to platform admins with `platform.chargeback.read`); the `chargebacks` RLS policies grant the same reads (#1113), and no client writes a chargeback. They aren't refunded on top if the tournament is cancelled or moved: see [refund-flow.md](./refund-flow.md).

**Alerts.** Admins are emailed when a chargeback opens (`chargeback_opened`, or `chargeback_unmatched` when nothing could be booked) and when it is reversed (`chargeback_reversed`), linking to `/admin/chargebacks`. Every Monday at 01:30 UTC (09:30 MYT) they get a reminder for each one still open (`chargeback_still_open`), until it is closed or reversed: `.github/workflows/chargeback-reminders.yml` POSTs `/api/v1/cron/chargebacks` (`remindAdminsOfOpenChargebacks`). Responding to the dispute (evidence: the registration, attendance, the Terms accepted) is done in the CHIP dashboard before CHIP's deadline.

**Subscription.** CHIP's company-level webhook must include `payment.charged_back` and `payment.chargeback_reversed`. As with refunds, a narrower subscription fails silently.

## Topping up the CHIP Send balance (#552)

A registration CHIP refuses for want of balance comes back as its own outcome, `insufficient_balance`, not a generic error, and the row stays `pending`. Registered on an approval or an organizer's save, it emails every platform admin straight away (`send_balance_empty`, naming the organization). The daily pending pass doesn't alert per account: it stops at the first refusal, since the rest would be refused too, and leaves them for the next run, whose balance check has already alerted.

To top up: request a Send limit increase (`POST /send/send_limits`, or the CHIP Send dashboard) for enough to cover the alert's "needed" figure. CHIP emails the account's approvers; one of them clicks **Approve** before CHIP's 12:00 PM (MYT) cut-off, and the money moves from the Collect settlement into the Send balance. The next daily run then registers the waiting accounts and sends the payouts parked on budget. Who watches and tops up the production balance is an ops decision; until it is made, it stays on the release checklist.

## Emails

| Email | To | When |
|---|---|---|
| Payout processed / failed | Recipient org, and the organizing org if a beneficiary was paid | Settlement |
| Early payout approved / declined | Organizing org | Review |
| Admin payout alert | Every platform admin | Early request filed; payout parked on budget (once per budget request); CHIP Send balance low (each daily run while it is); a bank account refused for want of balance (on approval or save); a failed payout paid after all |
| Payout nomination | Nominated org | Nomination |

Organization emails go to owners, admins and the contact address (`loadOrganizationRecipients`). None of them carries more than the last 4 digits of an account number.

## Deliberate differences from refunds

- **A failed payout is terminal, and a retry is a new row** linked via `superseded_by`. A failed refund stays `pending` for a retry on the same row. CHIP requires a send instruction's `reference` to be unique, so the same payout id can't be sent again after a hard failure.
- **The ledger's `organization_id` is always the organizing org**, even when a beneficiary is paid, because the summary view groups on it. An entry carrying the beneficiary's id would never drain the organizer's balance. The recipient is on `payouts.recipient_org_id`.
- **More settled than available is booked anyway**, flagged `over_payout` and logged at error level. The money has left, so refusing to record it would make the ledger lie.
- **A late `paid` on a failed payout is booked too (#1004).** CHIP can report a transfer complete after we marked it failed. `settle_payout` then flips the row to `paid` and books its ledger row, so the money isn't sent again. A retry (`superseded_by`) that is still `pending` is stopped: it is failed with `superseded_by_late_paid`, and the paid row's link to it is cleared. A retry already being sent can't be stopped, so the link stays and the result says so. Either way the platform admins are emailed (`payout_paid_after_failed`); if the retry completes too, the organizer has been paid twice and the second transfer is recovered by hand.

## CHIP Send behaviour worth knowing

- **Insufficient balance is a 400 in practice, not the documented 403.** The sandbox answers create-send-instruction with `400 {"message":"Balance not enough. Please increase your Send Limit"}`. `ChipSendError.insufficientBalance` covers both.
- 401, 408, 429 and 5xx stay retryable. Other 4xx are terminal.
- **Each successful transfer costs RM1 (`CHIP_SEND_FEE_CENTS`), taken from the Send balance.** The pre-send balance check and the budget request both use payout + fee, or an approved allocation would still leave the payout short.
- A budget request emails every approver, so a re-run won't send another while one is pending. **It tops up the platform's balance, not one payout's**, so it is its own row: `send_budget_requests` (`451_send_budget_requests_table.sql`, #1117; was `payouts.chip_send_limit_id`), with CHIP's `chip_send_limit_id`, the `amount_cents` asked for (payout plus fee), and its outcome. `uq_send_budget_requests_one_pending` allows **one pending request platform-wide**: a payout that comes up short while one is pending points at it and waits, with no new request and no second admin email (`requestSendBudget`, `src/services/payouts/send-budget.ts`). Each run that finds the pending request no longer pending in CHIP records the outcome once, `approved_at`, or `expired_at` with CHIP's `expiry_reason`, and asks again if the balance is still short. An expired one is replaced by a new row, and CHIP's `expiry_reason` is logged: the settlement balance no longer covered it, the 12:00 PM (MYT) approval cut-off passed, a newer request superseded it, or the settlement is on hold. If two runs race, the loser's CHIP request is logged and it waits on the winner's row. Only platform admins with `platform.payout.read` can read the table, and only the payout run writes it; `supabase/tests/send_budget_requests.sql` covers it.
- **Rate limits are per API key, per 5 minutes:** 100 send instructions, 60 bank account registrations, 60 budget requests, and 300 for everything else under `/api/send`. A `429` releases the claim, so the payout goes back to `pending` for the next run. The daily run sends `PAYOUT_CONCURRENCY` at a time, which stays far below these limits at today's volume. See CHIP's [rate limits](https://docs.chip-in.asia/chip-send/api-reference/rate-limits).
- **The webhook** settles from the instruction's `state` and falls back to the recorded amount when CHIP's is unusable. See [chip-webhook.md](./chip-webhook.md#chip-send-webhook).

## Beneficiary nomination

A tournament may nominate another approved organization to receive its payout. `nominate_payout_beneficiary` takes `payout.beneficiary.nominate` on the organizing org, and `accept_payout_nomination` takes `payout.beneficiary.respond` on the nominee, so a one-sided nomination can't move money. Until accepted, the payout stays with the organizing org. The nominee can instead decline a pending nomination (`decline_payout_nomination`, same permission), which clears it; an accepted one can only be withdrawn by the organizer. Nominating emails the nominee's payout managers, and the nominee's answer emails the organizing org's: accepted (the payout now goes to the nominee) or declined (it stays with the organizer). A repeated accept emails no one (#562).

Both live on `tournament_details` (`beneficiary_organization_id`, `beneficiary_accepted_at`, #1103), readable by the organizing org's staff, and only the nomination functions write them. They are money fields, frozen at the first paid registration (`guard_tournament_beneficiary_columns`), so a nomination still pending at that point lapses. They also lock when the tournament starts, like every other field in the edit policy ([tournament-editing.md](./tournament-editing.md)): from the start date, nominating, withdrawing, accepting and declining are all refused, and the nominee's pending list leaves the nomination out (#594). A trigger (`guard_tournament_beneficiary_columns`) also refuses any write to them from a user JWT, in case a client write policy is ever added, and a beneficiary that is the organizing org itself (`NOMINATION_SELF`). Early payouts are blocked whenever a beneficiary is set. The organizing org stays liable for any claw-back.

## Known limits

- `current_organizer_agreement_version()` in SQL has to be bumped alongside `ORGANIZER_AGREEMENT_VERSION`. A test fails if they differ.
- A bank account whose registration or settlement failed, or whose verdict webhook was lost, stays `pending` until the next daily run, unless the organizer re-saves it. Nothing can be paid to it until then.
- A payout left `processing` by a lost webhook stays reserved until the daily run finds it, up to `PAYOUT_STUCK_HOURS` plus a day. Retry send can't finish one that has an instruction; only the reconciler asks CHIP about it.
- **The end instant follows the schedule only when it covers the last day** (#524). Without one, a tournament ends at midnight after its `end_date`, even if its last round finished in the afternoon, so the payout is up to a day later than it could be.
