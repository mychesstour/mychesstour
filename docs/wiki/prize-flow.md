# Prize flow (platform-managed prize pool)

How MY Chess Tour collects a tournament's prize money from its sponsors and pays the winners (#523). It is **opt-in per tournament**: `prizes.distribution = "platform"`. By default (`"organizer"`) the organizer pays their own winners off-platform and none of this applies.

> **The governing rule: the platform never pays out prize money it has not collected.** Prize money is ring-fenced from organizer revenue at every level: its own ledger types, its own balance, and a hard funding check before any winner is paid.

Entry fees never fund prizes (`src/lib/tournaments/prize-funding.ts`). Every declared prize names an external source (sponsor, grant, the organizer's own funds), and this flow is the platform acting as escrow and paymaster for that externally funded pool. As in the [payout](./payout-flow.md) and [refund](./refund-flow.md) flows, money state lives in Postgres (`SECURITY DEFINER` functions, row locks), network calls happen outside those transactions, and settlement is idempotent.

## The ledger

```
funded    = prize_funding paid in             tournament_payout_summary
paid out  = player_prize paid out             tournament_payout_summary
returned  = prize_return paid back            tournament_payout_summary
balance   = funded - paid out - returned      prize_pool_balance_cents
returning = returns queued, not yet settled   prize_returns
reserved  = APPROVED awards not yet settled   prize_awards
available = balance - returning - reserved    available_prize_pool_cents
```

`net_payout_cents` never reads any prize type, so prize money moves the organizer's revenue by nothing, in either direction. Both ledger rows carry the **organizing** org's id, like every `payments` row, so they group with the tournament in the summary view. `prize_pool_position(tournament)` returns all of the above (`returned_cents`, `returning_cents`) plus `declared_cents`, `fully_funded` and `forfeited_cents` (awards forfeited after the three-month claim window, below). Every caller reads it from there.

## Money in: funding

Funding is automatic. The organizer never types in an amount or forwards a link.

1. **Declare.** In the wizard's Prizes step, every prize with money names its funder (`prizes[].funding.funder_name`). When the platform distributes the prizes, the step also asks for each funder's email. Those addresses are saved through their own route (`PUT .../prize-funder-contacts`) into `prize_funder_contacts`, **never into `tournaments.prizes`**. That document is readable by anyone once the tournament is listed (the "Public can view published tournaments" policy), and a sponsor's address is not public. A funder is matched by name, ignoring case and surrounding spaces, so "ACME" on one category and "acme " on another are one sponsor with one link.
2. **Publish.** `POST .../publish` refuses a platform-distributed pool unless every funder has an address. It then moves the tournament to **`pending_funding`** instead of `published` (below), and calls `syncPrizeFundingRequests` (`src/services/prizes/funding-requests.ts`).
3. **Ask.** The sync has two halves.
   - **Rows.** `reconcile_prize_funding_requests` works under the tournament lock and keeps **one open `prize_fundings` request per funder** for what that funder still owes (their declared share, `declared_prize_funders`, minus what they have paid).
   - **Network.** Outside the transaction, the app creates each new request's CHIP Collect purchase (`reference` = the row id, no due date, since a sponsor may take days). It then emails the funder `prize-funding-request`, which shows their amount, the prizes it funds and the link.
4. **Pay.** The sponsor pays on CHIP and lands on `/prize-funding/thank-you`.
5. **Settle.** The **existing** Collect webhook (`webhooks/chip/route.ts`) looks for a `prize_fundings` row **before** the registration path: by purchase id, then by reference. When it finds one, `settle_prize_funding` books one `type='prize_funding'` ledger row and marks the contribution paid. It never reaches `settle_checkout_attempt`. It follows the same rules as registrations:
   - an amount that doesn't match is left pending for a person to look at;
   - a late `paid` beats an earlier failure;
   - a repeat delivery does nothing.

   When this payment completes the pool, the tournament is **listed** (see below).

### Keeping the requests in line with the prizes

The reconcile runs again whenever what is owed might have changed: a prize edit on a tournament that is out of draft, saving funder contacts, an approved cancellation, the organizer's **Retry** on the manage page, and the daily run. For each funder:

| What it finds | What it does |
|---|---|
| The funder owes nothing (fully paid, or dropped from the prizes) | Cancels every open request |
| An open request already asks for exactly what is owed, at the current address | Keeps it, and cancels any others |
| Anything else (the share or the address changed, or the last payment failed) | Cancels the open requests and asks again with a fresh link |
| No address on file | Creates nothing. The funder is reported in `missing_contacts` and the manage page warns about them |

A cancelled request (`cancelled_at`) has its CHIP purchase cancelled too, as a best effort. If it is paid anyway, the money is booked. Real money wins, and any surplus is residual (below).

If CHIP fails while a link is being created, the request stays open with no link, and the next sync retries it. A link created for a request that was cancelled or linked in the meantime is cancelled rather than kept.

### Pending funding: unlisted until funded

A platform-distributed tournament with prize money **is not visible to the public until its pool is fully funded** (`funded >= declared`). Otherwise players would see, and pay into, an event whose advertised prizes have no money behind them.

- **Publishing** sets `status = 'pending_funding'`. The slug, `published_at` and `registration_closed_at` are stamped as for any publish, but the "Public can view published tournaments" policy and every public query read `status = 'published'` only, so the tournament stays hidden. The organizer sees it as "Awaiting Prize Funding". They can still edit it under the published rules, and they can request its cancellation (a sponsor who never pays is the usual reason). There is no registration to close.
- **Listing.** `release_funded_tournament` moves it to `published` once the pool is complete, but never once its first day has begun at the venue (`tournament_start_instant`, the start-side twin of `tournament_end_instant`). It is called by `settle_prize_funding` (reported as `went_live`) and at the end of every reconcile. That covers an edit that lowers the prizes to what has been paid, and a switch to the organizer paying the winners before anything was paid in. The webhook (or route) then refreshes the public pages, and `tournament-listed` tells the organization's owners and admins.
- **Dates passing while it waits (#612).** See [below](#when-the-dates-pass-while-it-waits-612).
- **Organizer-paid tournaments** (`distribution = "organizer"`) and tournaments with no prize money are listed the moment they are published, as before.

Taking distribution away from the platform is refused once any sponsor has paid in, because that money is held for the winners.

### When the dates pass while it waits (#612)

The daily run's funding pass looks at each `pending_funding` tournament's dates, with today resolved at the venue in the app (`fundingDeadlineStage` in `src/lib/tournaments/funding-deadline.ts`, built on `getTodayInTimeZone`):

| Stage | When | What happens |
|---|---|---|
| Collecting | More than 7 days before the registration deadline (venue calendar dates) | Reconciled as usual |
| Deadline near | From 7 days before the deadline | The organization's owners and admins are emailed **Prize fund still incomplete** once (`claim_funding_reminder` stamps `funding_reminder_sent_at`), and the manage page shows a banner. Both say what is still owed and what the organizer can do: remind the sponsors, move the deadline, lower the prizes, pay the winners themselves (only while nothing has been paid in), or cancel. Still reconciled |
| Deadline passed | From the deadline instant | The same, worded for registration having closed: once funded, the tournament lists with registration closed unless the organizer moves the deadline. The reminder is not sent again if it already went out |
| Start reached | The venue's today is the start date | `cancel_unfunded_tournament` cancels it and closes any cancellation request still under review (approved, no reviewer). The pass then reconciles once more, which withdraws every open payment link, and nothing else is asked. Anything already paid in is queued back to the sponsors ([below](#returning-money-to-the-funders-610)). The organizer gets **Tournament cancelled** and the admins get an alert |

`cancel_unfunded_tournament` re-checks `tournament_start_instant` itself, so the database never cancels a tournament early on the app's word. A tournament awaiting funding has no registrations (checkout requires `published`), so nobody is refunded. The reminder is sent once: moving the deadline later doesn't send it again.

### The registration gate (backstop)

Once listed, a tournament can still have its prizes **raised** until the first paid registration freezes them. That reopens the gap. The reconcile asks the funders for the top-up, and registration is paused until it is paid. Three places enforce this:

- the checkout route asks `prize_pool_blocks_registration` first and answers `422 PRIZE_POOL_NOT_FUNDED`;
- `start_checkout` (and its one-registration forms) refuses the same way, as the backstop. They check under the tournament row lock, so a checkout and a prize edit happening together always see each other (`supabase/tests/prize_pool_checkout_race.sql`);
- the public page reads the gate live (outside the tournament cache) and shows "Opens Once Prizes Are Funded".

**A player already paying is protected too.** The gate runs when a checkout starts, but `settle_checkout_attempt` doesn't run it again, since it can't refuse money already taken. Without a further rule, a player holding a live CHIP link could pay after the prizes were raised and be confirmed against a pool that no longer covers them. So while any checkout hold is live (the 10-minute window, after which CHIP's `due_strict` makes the link unpayable), `guard_tournament_prizes_in_checkout` (003) refuses a prize change that would leave the pool short. The edit route answers `409` and asks the organizer to try again in 10 minutes. A change the money already paid in still covers is allowed, and organizer-paid tournaments are never held.

One case is left uncovered. A payment made just before its link lapsed may have its webhook arrive after a raise that was saved once the window had passed. That player paid while the pool still covered the prizes. The raise still asks the funders for the top-up and pauses further registration.

## Winners of every tournament (#831)

Every published tournament that declares prizes gets a **Winners** section on the manage page from its last day of play (venue timezone). It covers organizer-paid prizes and prizes with no money (trophies, medals, certificates, a place with no amount), not just the platform's prize pool.

- **One source per prize.** A platform-distributed prize **with money** is entered as a prize award (below) and its winners are its `prize_awards` rows. Every other prize is entered with `POST .../winners` → `record_tournament_winner` and stored in `tournament_winners` (tournament, category and place, player, who entered it and when). The function refuses a platform money prize (`prize_paid_by_platform`), so a prize's winners never live in both tables and the results can't disagree with what was paid. `tournament_winners` moves no money and nothing reviews it.
- **Checks.** The same as entering an award, apart from the money: published, not cancelled, no cancellation under review, from the last day of play, a declared prize (`is_declared_prize`, any amount), a winner with a confirmed registration. Ties are several winners for one prize; the same player can't hold one prize twice (`23505`).
- **Corrections.** `DELETE .../winners/[winnerId]` → `remove_tournament_winner` takes a result back so the right player can be entered.
- **Final after 30 days.** Both functions refuse with `results_final` once 30 days have passed since the last day of play (venue timezone), so published results stop changing. After that a wrong result is a support request. Prize awards keep their own review and are unaffected.
- **Permission.** `tournament.edit` (owner and admin), since no money moves. Prize awards stay `payout.request` (owner only); the section offers those prizes to the owner only.
- **Audit.** Entries and removals are audited under `tournament-winner.record` and `tournament-winner.remove`, scoped to the organization through the tournament.

### Showing the winners to players (#833)

The public tournament page (`/tournaments/[slug]`) gets a **Winners** tab once at least one winner is recorded (`loadPublicWinners`, `src/services/prizes/public-winners.ts`). It lists each declared prize in the order the tournament declares them, its winners in the order they were entered, and the declared prize money where there is some.

- **Names only.** Each winner is shown by the name the starting rank shows (first and last name). No account details, amounts paid or award states.
- **A platform money prize appears once an admin approves its award**, since the admin checks it against the arbiter's results. A pending, rejected, withdrawn or failed award isn't shown. Results recorded in `tournament_winners` appear as soon as they are entered.
- **Read live.** The winners are read on each request, outside the cached tournament document (as the starting rank and the prize-pool gate are), so entering, removing, approving or failing a winner shows at once and there is no cache entry to invalidate. They are only read from the last day of play.
- **Past tournaments.** The tab works on any published tournament's page, so it covers the 30-day past list now and the archive later (#620).

### Reminding the organizer (#832)

`tournaments_awaiting_winners(organization)` lists the published tournaments that declare a prize (`declares_prizes`), have a confirmed player and no cancellation under review, are inside the results window, and have no winner yet: no `tournament_winners` row and no live prize award (one not rejected, withdrawn or failed).

- **Email.** The daily run's last pass (`winnerReminders`, `src/services/prizes/winner-reminders.ts`) calls `claim_winner_reminders(7)` and emails the organization's owners and admins `winners-reminder`, linking to the manage page's Winners section. The first goes out the day after the last day of play; a second goes 7 days later if the winners are still missing; then no more. Each is recorded in `winner_reminders` before it is sent, so a rerun never sends it twice, and a failed send isn't retried. For a platform-distributed pool the email says the winners' prize money is waiting for these entries.
- **Dashboard.** The organization dashboard shows "Enter the winners of …" for the same tournaments from the last day of play (`GET /api/v1/organizations/[orgId]/winners-due`, `tournament.edit`).

## Money out: awards

1. **Enter.** After the event (from the last day of play, in the venue's timezone), the organizer names each winner in the manage page's Winners section, with the amount: `POST .../prize-awards` → `enter_prize_award`. The winner must hold a **confirmed registration** for the tournament. The prize must be one the tournament declares: a category's place, or a special prize by name. Several awards may share one prize (a tie), but together they can't exceed its declared amount, and the same player can't hold one prize twice. Entering reserves nothing and emails every platform admin.
2. **Review.** A platform admin checks the award against the arbiter's results at `/admin/prizes` (`PATCH /api/v1/admin/prize-awards/[id]`). A wrong name here would be an irreversible transfer. `review_prize_award` is **the hard guard**. Under the tournament row lock it refuses unless the pool is fully funded and
   ```
   amount <= available_prize_pool_cents(tournament, this award)
   ```
   Every approval takes the same lock and reads the reservations committed before it, so concurrent approvals can't together exceed the collected pool (`supabase/tests/prize_award_review_race.sql` runs two at once). Approving reserves the money and emails the winner (`prize-awarded`): the account it will go to, or a request to add or fix their bank details.

   **Withdrawing (#611).** Until an admin reviews it, the organizer can take an award back from the manage page (`POST .../prize-awards/[awardId]/withdraw` → `withdraw_prize_award`, `payout.request`), for a wrong winner or amount. A withdrawn award is stored as `approval = 'rejected'` with `withdrawn_at`/`withdrawn_by` and no reviewer, so it leaves the review queue at once, frees its prize, and the corrected award can be entered straight away. The function takes the tournament lock and then the award, as review does, so a withdrawal and an approval of the same award run one after the other: an approved award can't be withdrawn (`PRIZE_AWARD_NOT_WITHDRAWABLE: approved`), and a withdrawn one can't be reviewed (`PRIZE_AWARD_WITHDRAWN`). `supabase/tests/prize_award_withdraw_race.sql` runs both orders. Reversing an approved award stays an admin decision. The audit trail records the withdrawal as an update under `prize-award.withdraw`.
3. **Send.** `executePrizeAward` (`src/services/prizes/execute.ts`) is the `executePayout` twin. It has the same outcomes (`sent`, `paid`, `failed`, `awaiting_budget`, `blocked`, `skipped`, `error`), the same claim discipline (`claim_prize_award_send` re-checks the tournament and the pool under the lock and snapshots the winner's verified account), the same retry rules (`src/services/payouts/send-errors.ts`) and the same budget parking. `reference` is the award id.
4. **Settle.** `settle_prize_award` books one `type='player_prize'` row (`user_id` = the payee's account, which is the guardian's for a minor; the Send instruction id stays on `prize_awards.chip_send_instruction_id`), from the synchronous response or the Send webhook, whichever comes first. The winner gets `prize-paid` with CHIP's receipt. An over-settled award is booked anyway and logged at error level, as for payouts.

A **failed** award is terminal, as a failed payout is. CHIP requires a send instruction's `reference` to be unique, so the award id can't be sent again: the organizer enters the winner again (failed and rejected awards free their prize) and an admin approves the new row. **Retry send** on `/admin/prizes` re-runs an approved award that hasn't gone out.

**A late `paid` on a failed award (#1004).** If CHIP reports a failed award's transfer complete after all, `settle_prize_award` books it as paid and fails the winner's re-entered award for the same prize (same tournament, category and place) if it hasn't gone out (`superseded_by_late_paid`; one still awaiting review is rejected). When that re-entered award is already being sent or paid, or the failed one was forfeited, the late `paid` isn't booked: the prize can only be held by one live award, so an admin reconciles the two transfers by hand. Either way every platform admin is emailed (`prize_paid_after_failed`).

### What stops an award

| Check | Where | Result |
|---|---|---|
| Not platform-distributed, not published, cancelled, cancellation pending | enter, review | Refused (`PRIZE_AWARD_NOT_ALLOWED: <code>`) |
| Before the last day of play | enter | Refused |
| Winner has no confirmed registration | enter | Refused |
| No such declared prize, or the split would exceed it | enter | Refused |
| Pool not fully funded | review | Refused |
| Award beyond the uncommitted pool | review, claim | Refused at review; held at claim |
| Winner has no account, or it is pending or rejected | send | Held `pending`, money reserved (see below) |
| CHIP Send balance below prize + fee | send | Budget requested, held `pending`, admins emailed |
| Tournament cancelled | claim | Terminal |
| Three months since the tournament ended | enter, review, claim | Refused (`PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed`); the claim returns `claim_deadline_passed` and the daily run forfeits the award |

There is no minimum. A RM20 prize is a real prize, and the RM1 CHIP fee comes from the platform's Send balance, not from the winner.

## The winner's bank account

Players have their own `player_bank_accounts`, built like `organization_bank_accounts`: a SWIFT code from `src/lib/reference/malaysian-banks.ts`, one active row per player, superseded (`set_player_bank_account`) rather than updated, so any change goes back to `pending`. They are edited in Settings (`PATCH /api/v1/profile/banking`). The full number is never returned. There is no destination-uniqueness index, because siblings' prizes often go to a parent's account.

Registration with CHIP Send reuses `src/services/payouts/bank-account.ts` (`registerPlayerBankAccount`), and the verdict settles through the same `settle_bank_account_verification`, which looks in both tables. **A player's account is not registered when it is saved.** Each registration is a CHIP verification, and most players never win a platform-distributed prize. It is registered the first time an approved award needs it, inside `executePrizeAward`. An award waiting on an account goes out as soon as it can:

- when the winner saves their details (the banking route calls `sendAwardsAwaitingBank` after the response);
- when CHIP verifies the account (the Send webhook hands player verdicts to `onPlayerBankVerdict`; a **rejected** account re-sends the awarded email asking the winner to fix it);
- when an admin confirms an account held because the bank's holder name didn't match the one the winner gave, or rejects it, which emails the winner as a CHIP rejection does ([Who the account belongs to](./payout-flow.md#who-the-account-belongs-to));
- on the daily run.

### Unclaimed after three months (#668)

A prize still unclaimed three months after the tournament ends is forfeited and its money goes back to the funders. The window was twelve months until #610 shortened it; Organizer Agreement clause 9 and Terms section 5 still say twelve (see [Known limits](#known-limits)). The usual reason is a winner who never adds a bank account the platform can verify.

- **The deadline.** `prize_claim_deadline(tournament)` is dated from the tournament's end date: a winner can claim through the same calendar date three months after `end_date`, and the deadline is the midnight after it, in the venue's timezone. A tournament whose last day is 10 March in Kuala Lumpur can be claimed for until the end of 10 June (11 June, 00:00 MYT). A date the target month lacks becomes its last day: 30 November runs to the end of February.
- **Guards.** From the deadline on, `enter_prize_award` and approving in `review_prize_award` refuse with `PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed`, and `claim_prize_award_send` returns `claim_deadline_passed`. The claim checks under the tournament lock, so the daily retry, a winner saving bank details late (`sendAwardsAwaitingBank`) and an admin's **Retry send** can't pay it, whichever runs first. An award already claimed before the deadline (`processing`) settles as usual.
- **Forfeit.** The daily run's `forfeit_expired_prize_awards` moves every approved award still `pending` past its deadline to `failed` with `forfeited_at` (and `processed_at` and a `failure_reason`). That releases its reservation, so the money shows as available, the residual returned to the funders, and in `prize_pool_position.forfeited_cents`. It takes the tournament lock, then the award, as the claim does (`supabase/tests/prize_claim_deadline_race.sql` runs both orders). It reuses `failed` so every rule that treats a failed award as terminal and unreserved still holds without a new `payout_status` value, which payouts share; `forfeited_at` tells them apart, as `withdrawn_at` does for withdrawals.
- **Who hears.** Every platform admin gets "Unclaimed prizes forfeited" once per tournament, with the total. The award shows as **Forfeited** on `/admin/prizes` and in the organizer's Winners section. The public Winners tab still lists the winner: the result stands.
- An award still awaiting review at the deadline reserves nothing. It can't be approved any more, so an admin rejects it.

### Dependents' prizes (#718)

`prize_awards.player_id` is always the winner, a `player_profiles` row (#1000). Whose account the money goes to is decided by `prize_payees()` (`006_payment_functions.sql`), the one rule that the claim, the award lists and the emails all read:

- **A minor** (an active guardianship with basis `minor`) holds no bank details: `set_player_bank_account` refuses them with `MINOR_DEPENDENT`. Their prize goes to a guardian's own `player_bank_accounts` row. That is the guardian with a verified account, else one who has an account, else the earliest guardianship. A guardian saving or verifying their account sends their minor dependents' waiting prizes too. The awarded email tells the guardian who is paid that the money goes to their account, or asks them to add one.
- **An adult with a helper** (`authorised`) keeps their own row. The helper enters it with `PUT /api/v1/me/dependents/[id]/bank-account`, under the financial consent they recorded (#717). The row records `entered_by`, and the holder-name check compares CHIP's holder name with **the player's name**, never the holder the helper typed. The route also refuses a holder that isn't the player (`HOLDER_NOT_PLAYER`).

`claim_prize_award_send` records `payee_player_id` (the guardian's own player row for a minor) and `payee_reason` (`winner` or `guardian_of_minor`) next to the snapshotted `bank_account_id`. CHIP Send is given the payee's email. A winner with no account and no contact email falls back to the support address rather than never sending.

## The daily run

`POST /api/v1/cron/payouts` (see [payout-flow.md](./payout-flow.md#the-daily-run)) ends with six prize passes. Their counts are `stuckPrizes`, `forfeitedPrizes`, `retriedPrizes`, `prizeFunding`, `prizeReturns` and `winnerReminders`:

1. **Stuck awards** (`src/services/prizes/sweep.ts`). An award `processing` for over `PAYOUT_STUCK_HOURS` is handled one of two ways. One with an instruction is settled from CHIP's single-instruction GET. One claimed without an instruction is resumed.
2. **Expired awards** (`forfeitExpiredPrizeAwards`). Forfeits approved awards still unclaimed three months after their tournament ended and alerts the admins ([Unclaimed after three months](#unclaimed-after-three-months-668)). It runs before the retry, so an expired award is forfeited rather than retried.
3. **Pending awards.** Every approved, unsettled `pending` award goes back through `executePrizeAward`. This is also what registers a waiting winner's account.
4. **Funding** (`sweepPrizeFundingRequests`). Every `pending_funding` tournament is reconciled, after its dates are checked: a reminder near the registration deadline, and cancellation once its first day has come ([above](#when-the-dates-pass-while-it-waits-612)). The counts include `reminded` and `cancelled`. That asks again, with a fresh link, any sponsor whose payment failed, and retries any link CHIP refused at publish. Then any link still missing elsewhere is created (a top-up on a listed tournament).
5. **Returns** (`queuePrizePoolReturns`). Queues what every pool can give back to its funders ([Returning money to the funders](#returning-money-to-the-funders-610)). The 5-minute refund sweep sends it.
6. **Winner reminders** (`sendWinnerReminders`). Emails the organizers of finished tournaments with no winners yet ([Reminding the organizer](#reminding-the-organizer-832)).

## Returning money to the funders (#610)

**Decision (#523):** any part of a pool that isn't awarded (a prize with no eligible winner, a forfeit, anything paid in beyond the declared prizes) is **returned to the funders, pro rata to what each paid in, less transfer costs, once every award for the tournament has been settled**. A prize unclaimed after the claim window (three months from the tournament's end date since #610) is treated the same way, and a tournament cancelled before results are certified returns the whole pool. Section 9 of the Organizer Agreement says this, apart from still naming twelve months. If the two ever disagree, the agreement is what will be held against us, so change them together.

The return is automatic and runs like a cancellation refund ([refund-flow.md](./refund-flow.md)): queue in the database, refund through CHIP, settle, with the webhook as the authoritative settle.

### How much goes back, and when

`prize_pool_returnable(tournament)` decides. Money already returned, and returns still in flight, are taken off first.

| The tournament | Held back | So what goes back |
|---|---|---|
| Cancelled | Approved awards already being sent (`processing`). An approved award still `pending` is never sent once the tournament is cancelled. | The whole pool |
| Published, past the claim deadline | The same | Everything unclaimed, forfeits included |
| Published, after the last day of play | Every declared prize not yet paid, and any award entered or approved beyond that | Only money paid in beyond the declared prizes |
| Not distributed by the platform (distribution was taken back before anything was paid, and a cancelled link was paid anyway) | Awards being sent | Everything |
| Before the last day of play, awaiting funding, or with a cancellation under review | Everything | Nothing |

**Why a prize with no winner waits for the claim deadline.** Winners can be entered until the claim deadline, three months after the tournament's end date, and nothing records that a prize has no eligible winner. So the money for a declared prize stays held until its claim deadline, then goes back with the other unclaimed money. Anything paid in beyond the declared prizes goes back as soon as the tournament is over.

### The four phases

1. **Queue.** `queue_prize_pool_return(tournament)` takes the tournament lock and splits what is returnable across the paid `prize_fundings` rows: pro rata to what each purchase paid in, never more than a purchase has left to refund, and the rounding remainder to the earliest payments, so the shares always add up exactly. One `prize_returns` row per purchase per return. A funder who paid in more than one purchase gets a share on each. In-flight returns are already counted, so calling it again queues nothing. It is called when an admin approves a cancellation and by the daily run, which also catches a link paid after the tournament was cancelled ("real money wins").
2. **Fire.** The refund sweep (`POST /api/v1/cron/refunds`, every 5 minutes) fires returns after cancellation refunds, inside the same time budget (`sweepUnfiredPrizeReturns`). `claim_prize_return_fire` stamps `last_fired_at` and hands back the funder's CHIP purchase, the share and what earlier returns already took back from it. `firePrizeReturn` sends a partial refund (`refundChipPurchase(purchase, { amount })`), or a full one when the share is the whole purchase.
3. **Settle.** `settle_prize_return` books one `type='prize_return'` ledger row (the organizing org's id, no user; the CHIP refund Payment id stays on `prize_returns.chip_refund_id`) and stamps the return. It follows `settle_refund`'s rules: a repeat does nothing, a failure leaves the return pending with `failed_at`, and a late success beats an earlier failure.
4. **Webhook.** A refund event on a purchase that belongs to a `prize_fundings` row goes to the return, never to a player refund: matched by the CHIP refund id (a redelivery), else the open return for the refunded amount, else the most recently fired.

**Transfer costs.** A CHIP Collect refund passes no transfer cost on, so nothing is deducted.

### When CHIP can't refund

A refused or failed refund emails every platform admin ("Prize fund return failed") and shows on **`/admin/prize-returns`**, with the funder, tournament, amount and state. Once nothing has been sent for 15 minutes, an admin can:

- **Retry return.** Checks the purchase at CHIP first, as the stuck-refund re-fire does: a share CHIP already refunded is settled from CHIP's record, and a refunded total that doesn't match ours is left for a person.
- **Record a return made another way.** For a purchase CHIP will no longer refund (CHIP's refund window, a closed bank account), ops send the money another way (a CHIP Send or bank transfer) and record its reference. `record_manual_prize_return` books the ledger row with `payment_method = 'manual'` and no CHIP id. It is refused while a refund is in flight, so a late webhook can't settle the same share twice.

The funder is emailed **Prize fund returned** once their share settles, in the organizing organization's language, with the amount, why it came back and where it went.

## Chargebacks on prize funding (#916)

A sponsor can dispute their funding payment after the pool counted it. `record_chargeback` books a `type='chargeback'` payments row against the tournament with no registration, up to what is left of that funding, and the pool counts as funded only what is still collected: `prize_pool_position.funded_cents` subtracts it, so `balance_cents` and `available_cents` drop and no award can be approved beyond the money held. A platform pool that is no longer fully funded stops new registrations (`prize_pool_blocks_registration`) until it is made good. The charged-back funder is left out of any [return to funders](#returning-money-to-the-funders-610) (`prize_funding_charged_back_cents` comes off their share), since they already have the money back. The organizer's payout isn't held: the loss is the pool's, not the organizer's. If winners were already paid more than the pool now holds, `/admin/chargebacks` shows the shortfall, which is MCT's to recover from the sponsor. A reversal books the funding back. See [payout-flow.md](./payout-flow.md#chargebacks-916) for the webhook and admin side.

## Emails

| Email | To | When |
|---|---|---|
| Prize fund payment | Each funder | Publish; again with a fresh link when their share or address changes, or their payment failed |
| Tournament is open | Organization owners and admins | The payment that completes the pool lists the tournament |
| Prize fund still incomplete | Organization owners and admins | Once, from 7 days before the registration deadline, while the tournament awaits funding |
| Tournament cancelled (unfunded) | Organization owners and admins | The daily run cancels a tournament whose first day came before its pool was funded |
| Admin alert: unfunded tournament cancelled | Every platform admin | The same |
| Prize awarded | Winner | Admin approval; again if their account is rejected while the award waits |
| Prize paid | Winner | Settlement, with CHIP's receipt |
| Admin alert: prize winners to review | Every platform admin | A winner is entered |
| Admin alert: awaiting budget | Every platform admin | An award is parked on CHIP Send budget |
| Admin alert: unclaimed prizes forfeited | Every platform admin | The daily run forfeits awards unclaimed three months after their tournament ended, once per tournament |
| Admin alert: failed prize paid after all | Every platform admin | CHIP completes an award marked failed |
| Prize fund returned | Each funder | Their share of a return settles, through CHIP or recorded by hand |
| Admin alert: prize fund return failed | Every platform admin | CHIP refuses or fails a return, once per return |
| Enter your winners | Organization owners and admins | The day after the last day of play, and 7 days later, while a tournament that declares prizes has no winners (any distribution) |

Best-effort and after the response, following the `Promise.allSettled` discipline in `src/services/email/email.ts`. **No email carries more than the last 4 digits of an account number.**

## Known limits

- The money for a declared prize with no eligible winner goes back only at the claim deadline, three months after the tournament's end date ([above](#how-much-goes-back-and-when)).
- **The legal text still says twelve months.** Organizer Agreement clause 9 and Terms section 5 (and their summaries in `src/lib/reference/legal.ts`) promise a twelve-month claim window; the app enforces three. They need a new version of both documents.
- No reminder goes to a winner before their prize is forfeited. The awarded email asks them for bank details when they win, and again if their account is rejected. Cancelling withdraws the open payment links automatically, and money already paid in goes back to the funders.
- A tournament still waiting for funding when its registration deadline passes is listed once funded, but with registration already closed. The organizer is reminded and the manage page says so; moving the deadline is up to them.
- A minor's prize goes to one guardian's account, chosen by `prize_payees()`. Guardians can't pick between themselves.
