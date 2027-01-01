# Refund flow (tournament cancellation)

How registered players get their money back when a **published tournament is cancelled**. Refunds go back through **CHIP Collect** (`POST /purchases/{id}/refund/`) against the original purchase. Like the [payment flow](./payment-flow.md), money state is enforced authoritatively in Postgres (SECURITY DEFINER functions + row locks) so the synchronous refund response and the async webhook can't corrupt it. For webhook signing/events see [chip-webhook.md](./chip-webhook.md).

Scope: this covers **player refunds on cancellation** (issue #477) and of [an entry paid for twice](#an-entry-paid-for-twice-1006), plus where players and organizers see a refund (#511) and the refund outcome emails (#512). Out of scope here, each tracked separately: player-initiated refund requests (#509), organizer refunds from the participant roster (#510), an admin list of all refunds (owned by the transactions screen, #109/#110), and organizer payouts / player prizes via CHIP Send (#375).

## Trigger

Refunds are initiated when a platform admin **approves** an organizer's cancellation request, or when a paid player takes the refund offered after an approved reschedule ([reschedule-flow.md](./reschedule-flow.md), #592: same amount, `reason = 'tournament_rescheduled'`, fired by the same sweep). The rest of this page describes the cancellation path. A cancellation is triggered when an admin **approves** an organizer's cancellation request (see [payment-flow.md](./payment-flow.md) for how a registration becomes `confirmed` in the first place). The two-step approval itself (organizer files → admin reviews) predates this flow; approval is where the money moves.

### Cancellation requests (#1108)

An organizer files a request with a reason (`POST .../cancel`, `tournament.cancel`), which adds a `tournament_cancellation_requests` row: `requested_by`, `requested_at`, `reason`, and `status` `pending`. A platform admin approves it or rejects it with a `review_note`. `reviewed_by` and `reviewed_at` record who decided and when, and the table's CHECKs keep that shape: a pending request has no review, and a rejection needs its note. A tournament has at most one request that isn't rejected (`uq_tournament_cancellation_requests_not_rejected`): the route answers `409` while one is pending, and an approved request has already cancelled the tournament. After a rejection the organizer may file again. Request ids are integers. Organization staff with `tournament.read` and admins with `platform.tournament_cancellation.read` can read the requests; every change is audited under the organization.

**While it waits (#1186).**

- **Registration is paused.** The `guard_registration_paused` trigger refuses a new `checkout_attempts` row while a request is `pending` (`0140_tournament_cancellation_requests_functions.sql`), so paid and free entries both stop. `registration_closed_at` isn't touched: after a rejection registration opens again, unless the organizer or the deadline closed it meanwhile. An attempt that already exists can still be paid; the late-payment rule refunds it if the approval comes first. Pages read `registration_paused(tournaments)`, a computed field anyone can select. It tells only that registration is paused. Filing and reviewing both refresh the cached pages (`purgeTournamentPages`).
- **Admins are told.** Filing emails everyone with `platform.tournament_cancellation.review` (`src/services/tournaments/request-alerts.ts`). The daily `/cron/tournament-requests` reminds them 3 days and 1 day before the start, by the date at the venue, once each (`tournament_request_reminders`).
- **It ends at the start.** From midnight of the first day at the venue, `review_tournament_cancellation` refuses to approve (`CANCELLATION_NOT_ALLOWED: tournament_started`, a 409 that says so on the admin page). The same daily job rejects the request with a standard note and no `reviewed_by` (`close_started_tournament_requests`) and emails the organization as for any rejection. Until then the pending request holds the payout.

## Data model

- **`refunds`** (`0169_refunds_table.sql`, #1114): one row per refund of an entry-fee line, with an integer `id`: the `registration_id`, the **line it refunds** (`payment_id`, a paid line of the registration, set when it is queued), `reason` (`refund_reason`: `tournament_cancelled`, `tournament_rescheduled`, `gateway_dashboard`, `duplicate_payment`, `overcharged`), `amount_cents`, `created_at` (when it was queued) and the CHIP refund it is part of (`checkout_refund_id`). A refund queued without an amount is for what is left of the line (`trg_refunds_amount`, see [Amount](#amount)). An event queues every refund except an `overcharged` one, which an admin makes (`created_by`) with a reason (`note`), so who caused it is on its source (`tournament_cancellation_requests.reviewed_by`, `tournament_reschedule_responses.responded_by`). A line can have several refunds, up to what was paid; the line must be that registration's (`refunds_payment_id_registration_id_fkey`), and `trg_refunds_line` refuses a line whose attempt isn't paid or that charged nothing (`REFUND_LINE_NOT_PAID`, 23514). `trg_refunds_attach` puts a new refund in its checkout's refund (below). The player (or whoever acts for them), organization staff with `refund.read` and admins with `platform.refund.read` can read refunds; no client writes one.
- **`checkout_refunds`** (`0166_checkout_refunds_table.sql`, #1258, [ADR 0044](../adr/0044-one-chip-refund-per-checkout.md)): the refund we ask CHIP for, one per checkout, for every player it refunds: `checkout_attempt_id`, `created_at`, `last_fired_at` (when the app last asked CHIP for it; see [Stuck refunds](#stuck-refunds-and-the-re-fire-497)), `gateway_refund_id`, `failed_at` (first CHIP-reported failure; kept as history after a successful retry) and `processed_at`. There is no status column (#989): it is settled when `processed_at` is set, failed when `failed_at` is, and in flight when `last_fired_at` is. It settles or fails as a whole, so its players can't end up in different states. A refund queued while its checkout has one that hasn't been sent joins it, otherwise it opens a new one, so a checkout can have several over time. Whoever can read one of its refunds can read it; no client writes one.
- **`ledger`** `type='refund'` (#1119): when a refund settles, one entry is booked for its amount, negative, with the commission that goes back in it (`platform_fee_cents`), pointing at the refund and its line, at the instant `processed_at` is stamped (`trg_refunds_booked` checks the two at commit, and `uq_ledger_refund` books a refund once). `tournament_payout_summary` takes each refund entry off (the organizer gives back the net, the platform its commission), so a fully-refunded tournament reverses revenue and fees to zero. The CHIP **refund** Payment id stays on `checkout_refunds.gateway_refund_id`. See [the ledger](./payment-flow.md#the-ledger).

## Amount

**What is left of what the player paid**: the line's `gross_amount_cents`, the entry fee as charged (early bird or late fee included), less any refund of it already made or queued (`refundable_cents`). That is the whole fee unless [part of it](#refunding-part-of-a-fee-1281) went back before. **The loss is shared with the platform**: the organizer gives back the line's net and MCT its commission, so on an approved cancellation the organizer's revenue for the tournament goes to zero and the player gets back everything they paid (#850, Organizer Agreement §7). The player never paid the commission itself; it was always the organizer's share.

**A purchase that paid for several players (#506, #1258).** A guardian can pay for several players in one CHIP purchase (a checkout attempt, see [payment-flow.md](./payment-flow.md)). CHIP is asked for one refund, for the total of every player being refunded. `claim_refund_fire` adds up their lines when the refund is sent and hands back that amount, the purchase total and what earlier refunds of the purchase returned. `fireRefund` sends `refundChipPurchase(purchase, { amount })` when the amount is less than the whole purchase, and refunds the purchase whole, with no amount, when it is all of it. Players who aren't being refunded are untouched. Players paid for in separate checkouts get separate refunds, because CHIP refunds a purchase, not a person.

## Flow (four phases across the DB / app boundary)

A CHIP refund is a network call and can't run inside a Postgres transaction, so the work splits:

1. **Queue (atomic DB)** — `review_tournament_cancellation(request_id, reviewer_id, action, review_note)` (`0170_refunds_functions.sql`; an integer request id; needs `platform.tournament_cancellation.review`), on approve, flips `tournaments.status='cancelled'` **and** inserts one unsettled `refunds` row per **confirmed** registration whose current line is on a paid attempt and charged something, pinned to that line and grouped into one `checkout_refunds` row per checkout, all in one transaction. A free entry, a `pending_payment` hold and a `cancelled` or `withdrawn` registration get none. A refund queued without an amount is for whatever is left of the line, and `trg_refunds_amount` skips it when nothing is, which makes it idempotent (#1281). A rejection needs a `review_note` (the admin route's body field too) and leaves the tournament published.
2. **Fire (app, off the request)** — the **refund sweep** (`POST /api/v1/cron/refunds` → `sweepUnfiredRefunds()`, `src/services/refunds/sweep.ts`), not the admin's request; see [The refund sweep](#the-refund-sweep-496). It loads unfired checkout refunds via `list_unfired_cancellation_refunds()`, then calls `fireRefund()` (`src/services/refunds/fire.ts`) for each, `REFUND_CONCURRENCY` (5) at a time. `fireRefund` first calls `claim_refund_fire()`, which stamps `last_fired_at` under a row lock and hands back the original purchase id, then `refundPurchase(originalPurchaseId)` (`src/services/gateway/purchases.ts`), with an amount when it isn't the whole purchase. Best-effort, never throws: a refund that doesn't go through stays pending.
3. **Settle (DB)** — `settle_refund(checkout_refund_id, gateway_refund_id, paid, gateway_fee_cents)` (`0191_ledger_functions.sql`) locks the checkout refund, no-ops if already `processed_at`, and on `paid` books one `refund` ledger entry per player + stamps `processed_at`/`gateway_refund_id`, and books [CHIP's fee](./payment-flow.md#chips-fees-1283) once for the whole refund, or lists it as not known yet. On failure it records the CHIP id, stamps `failed_at` (first time only), and leaves `processed_at` unset for a retry. Called either synchronously (terminal CHIP response) or from the webhook. It reports `newly_settled` / `newly_failed`: whether *this* call did the work.
4. **Webhook (authoritative async settle)** — `POST /api/v1/webhooks/chip` recognises the refund events via `chipRefundOutcome()` / `isChipRefundEvent()` (`chip.ts`), correlates `related_to` → original purchase → its checkout attempt → that attempt's `checkout_refunds` (`findRefundForPurchase`, `src/services/refunds/correlate.ts`), and calls `settle_refund`. It picks the one already holding that CHIP refund id (a redelivery), else the open one whose players add up to the refunded amount (the Payment's `payment.amount`). An amount that matches none is treated as [a refund made in the CHIP dashboard](#refunds-made-in-the-chip-dashboard-498), never guessed. A failure event names no refund and no amount, so if the purchase has several in flight it goes to the most recently fired. See [chip-webhook.md](./chip-webhook.md) for the events (`payment.refunded`, `purchase.refund_failure`, `purchase.pending_refund`).

## Idempotency & correlation

- **Queue**: `trg_refunds_amount` skips a refund of a line with nothing left, so re-approving/re-running can't double-create one, and refuses more than is left (`REFUND_EXCEEDS_PAYMENT`). It locks the checkout first, so two refunds queued at once are checked one after the other.
- **Settle**: two guards — `settle_refund` locks the `checkout_refunds` row and no-ops if `processed_at` is set, which also settles a sync-response + webhook race (the second waits on the lock, then sees `processed_at`); `uq_ledger_refund` is the belt-and-braces backstop.
- **Sync vs webhook**: the `200` body has **two shapes** and which one you get tells you whether the refund finished. A **Payment** object (`type: "payment"`, `status: "success"`) *is* the completed refund → settle immediately, and the later `payment.refunded` webhook is a no-op. A **Purchase** (`type: "purchase"`) with `status: "pending_refund"` means the acquirer is still processing → record nothing and let the webhook settle. Narrow with `isPendingRefund()` (`src/services/chip/interfaces/refund-response.ts`); its `id` is a *purchase* id on the pending shape, so it must not be written to `gateway_refund_id`.
- **The CHIP call**: `refundChipPurchase` sends an `Idempotency-Key`. Within one fire, it retries a network failure, `500` or `503` with that same key, so a refund whose response was lost is returned, not repeated. A `502` or any other `4xx` isn't retried, and the refund stays `pending` for the stuck-refund path. The key is new on every fire, because CHIP replays a key's first result and a failed refund has to be retryable. See [ADR 0025](../adr/0025-chip-clients.md).

## Who sees what (#511)

A refund reads as one of three states (`refundState`, `src/lib/refunds/state.ts`): **refunded** (`processed_at` set), **failed** (`failed_at` set, nothing cleared since; the refund is still owed), or **processing**.

- **Player**: `/my` (My Tournaments). `GET /api/v1/me/registrations` returns the refunds of each registration's fee, oldest first (state, amount, the reason for a partial one, queued (`created_at`) and cleared dates). An entry in a cancelled tournament sits under **Cancelled** with a "Tournament Cancelled" badge, and the card shows "Refund of RM 55.00 processing", "Refunded RM 55.00 on 11 Mar 2026 (MYT)", or a failed refund with the support address. RLS: "Players can view refunds of own registrations" scopes on the registration's owner, not `requested_by` (which is the reviewing admin for a cancellation refund).
- **Organizer**: the tournament manage page shows a **Refunds** section once refunds exist (player, amount, the reason for a partial one, state, date, totals by state), explaining the drop in the tournament's revenue and `net_payout_cents`. Gated on `refund.manage`, the same gate as the "Org refund managers can view tournament refunds" policy. The platform admin's read-only view of the page shows it too.
- **Admin, stuck refunds**: `/admin/refunds` lists refunds stuck in `pending` across tournaments, with a retry each, and the admin dashboard shows a banner while any are stuck. See [Stuck refunds](#stuck-refunds-and-the-re-fire-497).
- **Admin, every refund across tournaments**: not here. The transactions screen (#109, #110) owns the full cross-tournament list.

## Outcome emails (#512)

The payer gets **one email per tournament** (#1251), even when they paid in several checkouts, so four players are one email and not four. Players and guardians who didn't pay get none.

- **When.** Once every refund queued for that payer and tournament has completed or failed, or 24 hours after the first one finished (`REFUND_SUMMARY_MAX_WAIT`), so a stuck refund can't hold up the rest. Those still unfinished are shown as processing.
- **Afterwards**, only about a refund whose outcome isn't the one the payer was last told: a failed or processing one that has since finished, or one queued later. These are grouped the same way. After a date change, the email covers the refunds chosen so far and doesn't wait for checkouts that haven't answered.
- **What it says.** One line per player with the amount, the outcome and the payment method. The total counts completed refunds only. If any failed, the subject says so, and the email says the money is still owed and to contact support. Template: `refund-summary.html`. With a single line to report, the payer gets the **refund completed** or **refund failed** email instead (`refund-completed.html`, `refund-failed.html`).
- **What it covers.** `tournament_cancelled`, `tournament_rescheduled` and `overcharged` refunds, the last with its reason. A refund that only returns a second payment (`duplicate_payment`) keeps [its own email](#an-entry-paid-for-twice-1006), sent as soon as it settles. A line that was charged back is left out, unless its refund had already gone through.

`refund_notices` has a row for each outcome of a refund the payer has been told, and a refund is news while its current outcome has none. `claim_refund_summary` (`0174_refund_notices_functions.sql`) decides under a row lock whether a summary is due, records them there and returns their lines, so two callers can't send the same one. There are two callers: `notifyRefundSettlement()` (`src/services/refunds/notify.ts`), after a refund settles or first fails (`fireRefund` or CHIP's webhook), and the refund sweep, which sends the ones `list_due_refund_summaries` finds (`src/services/refunds/summaries.ts`) because the 24 hours can pass with nothing settling.

Best-effort and sent after the response: a failed email never undoes a refund, and never fails the webhook (CHIP would redeliver the settle), the sweep or the admin's retry. The notices are recorded before the email is sent, so one that fails to send isn't sent again.

The admin route sends the cancellation notice after its response (`notifyCancelledPlayers`, `src/services/cancellations/notify.ts`). Each address gets one, listing the players it covers (#1250). The sweep leaves a refund alone for `REFUND_SWEEP_GRACE_INTERVAL` (1 minute) after it was queued, so "refund completed" can't arrive ahead of "tournament cancelled". A synchronous failure (the CHIP call throws, or answers with a failure status) records nothing and sends nothing: only the `purchase.refund_failure` webhook marks a refund failed.

## The refund sweep (#496)

Approving a cancellation used to fire every refund inside the admin's PATCH. For a tournament with hundreds of confirmed players that can outlast the serverless function's time limit, leaving the remainder unfired. Now the approval only queues the refunds (phase 1) and a scheduled sweep fires them.

A payment that settles after the cancellation is queued the same way (#1003): `settle_checkout_attempt` confirms the registration (real money wins) and, finding the tournament cancelled, queues its `tournament_cancelled` refund in the same transaction, so the sweep picks it up with the rest. See [payment-flow.md](./payment-flow.md#happy-path).

- **Trigger.** `.github/workflows/cancellation-refunds.yml` runs every 5 minutes (GitHub's shortest schedule, and runs can start late) and POSTs `/api/v1/cron/refunds` with `CRON_SECRET`, like the payout and FIDE crons. Also runnable on demand from the Actions tab.
- **Chunked.** One call loads up to 100 checkout refunds and stops starting new CHIP calls once `REFUND_SWEEP_BUDGET_MS` (6s) has passed. That budget leaves room inside the route's 60-second limit and Cloudflare's per-request limits. The response is `{ fired, outcomes, more }`, and the workflow calls again while `more` is true, up to 40 calls a run. A run that doesn't finish leaves the rest to the next.
- **The work list.** `list_unfired_cancellation_refunds(p_min_age, p_limit)` returns unsettled checkout refunds with `last_fired_at` NULL that have a refund on a **cancelled** tournament, or one with `reason` `tournament_rescheduled` (#592) or `duplicate_payment` (#1006), oldest first. It leaves out refunds queued inside the grace period, ones with no CHIP purchase (the claim refuses those unstamped, so every run would retry them; they reach the stuck list instead), and refunds on tournaments that aren't cancelled, so a future player-requested refund awaiting review (#509) is never fired by it.
- **One shot.** A refund leaves the list the moment it is claimed. If it then doesn't settle (CHIP down, refused, failed, the function stopped mid-call), the sweep never retries it: once it is `REFUND_STUCK_AFTER_MINUTES` old it is on the Stuck refunds page below. The first fire skips the CHIP read the re-fire does: nothing can have moved on a refund nobody has fired.
- **Overlap is safe.** Two sweeps, or a sweep and an admin's Retry, both go through `claim_refund_fire`, so CHIP is called once.
- **Not stuck yet.** Every refund now starts out unfired, so `list_stuck_refunds` counts a never-fired refund only once it was queued `REFUND_STUCK_AFTER_MINUTES` ago. Before that the sweep hasn't had its chance, and the dashboard banner shouldn't go red on every approval.

The sweep goes through the shared `cron-call.yml`, which calls staging until launch with the staging environment's `CRON_SECRET` and `NEXT_PUBLIC_SITE_URL` (#835). See [Scheduled jobs](../../README.md#scheduled-jobs).

## Stuck refunds and the re-fire (#497)

Nothing retries a pending refund on its own. A refund gets stuck when the sweep never reached it, CHIP was down or refused the call, CHIP sent `purchase.refund_failure`, or the settling webhook was missed or mis-correlated (including an acquirer that answered `pending_refund` and then went quiet). The re-fire is how an admin gets it moving again.

**Stuck vs. in flight.** `pending` is overloaded: a refund fired a moment ago and waiting on its `payment.refunded` webhook looks exactly like a stuck one. `checkout_refunds.last_fired_at` tells them apart. `refund_fire_due()` says a refund may be fired again when it was **never fired**, was fired at least `REFUND_STUCK_AFTER_MINUTES` (15, `src/lib/refunds/stuck-after.ts`) ago with nothing settling it. A reported failure doesn't shorten that wait: `purchase.refund_failure` is correlated only by the original purchase, so a late failure from an earlier fire looks the same as one for the latest fire, and letting it make the refund due would let a second claim through while the latest fire is still reconciling or POSTing. `list_stuck_refunds()` and `claim_refund_fire()` both use it, so the list and the button can't disagree. The list also holds back a never-fired refund queued less than the threshold ago (the sweep's to fire), so it stays a subset of what the claim accepts.

**The claim.** Every fire, first or retry, goes through `claim_refund_fire(checkout_refund_id, min_age)`. It locks the row and refuses, without stamping:
- `settled`: `processed_at` or `gateway_refund_id` is set. Re-POSTing `/refund/` on a refunded purchase returns `400 purchase_refund_error`. `settle_refund` would shrug off a repeat, but CHIP shouldn't be asked to move the money twice.
- `not_found`.
- `in_flight`: not due yet.
- `charged_back`: the payer's bank already returned the money for every player in it. Left unstamped, so it is sent if the dispute is won. When only some were charged back, those are moved to a checkout refund of their own, unsent, and the rest are sent without them.
- `no_purchase`: the registration payment's checkout attempt has no CHIP purchase. Left unstamped so it stays on the list for someone to refund by hand.

Otherwise it stamps `last_fired_at = now()` and returns the purchase id, the players' total, the purchase total, and what earlier refunds of the purchase already returned. The lock means two admins pressing Retry together (or a retry racing the sweep) reach CHIP once.

**Reconcile before re-POSTing.** The admin re-fire (`fireRefund(id, { reconcile: true })`) reads the purchase from CHIP (`getPurchase`) before refunding, because the cases it exists for can leave money that already moved:
- `refunded` with nothing left refundable: the money went back and we never heard. Settled from CHIP's record: the refund Payment id comes from the `status_history` entry for `refunded` (its `related_object`), the player gets the completed email, and the late webhook (if it ever comes) is a no-op. Outcome `reconciled`.
- `refunded` with `refundable_amount > 0`: partly refunded at CHIP (an out-of-band refund, #498). Not settled as a full refund; left for a person. Outcome `needs_attention`.
- part of a purchase: CHIP's refunded total (`purchase.total - refundable_amount`) is compared with what earlier refunds already returned. Equal means this refund hasn't gone back yet, so it is POSTed. Equal plus this refund's amount means it went back and we never heard, so it is settled from CHIP's record (`reconciled`). Anything else is left for a person (`needs_attention`).
- `pending_refund`: CHIP is still on it. Not re-POSTed. Outcome `processing`.
- anything else: POST `/refund/` as on the first fire.
- CHIP can't be read: nothing is POSTed blind. Outcome `error`.

The first fire, from the sweep, skips this read: nothing can have moved yet, and it would halve how many refunds each time-boxed sweep call gets through.

**Where admins see it.** `/admin/refunds` (`StuckRefundsClient`) lists stuck refunds, one row per CHIP refund, oldest first, with the payer, the players, tournament, total, when it was requested / last sent / first failed, why it is stuck (never sent, no answer, failed, no CHIP purchase) and a **Retry refund** button that refunds everybody in it (`POST /api/v1/admin/refunds/[id]/refire`, where the id is the `checkout_refunds` id; answers 200 with the outcome, 404 for an unknown refund). The admin dashboard shows a red banner linking there while any refund is stuck, and says so if it couldn't check rather than showing nothing. `GET /api/v1/admin/refunds` returns the same list.

## An entry paid for twice (#1006)

A payer can finish an old checkout after paying on a newer one. The registration stays confirmed on the payment that came first, and `settle_checkout_attempt` queues a `duplicate_payment` refund of the other line in the same transaction, for its full gross. The refund sweep sends it like any other.

- **The organizer is never paid for it.** The second line counts as revenue until its refund settles, but an unsettled refund holds every payout (`refund_pending`), early ones included, and the refund reverses the line's whole split.
- **Only the extra lines go back,** in one refund if there are several. When the extra checkout also paid for other players, their lines are untouched.
- **A later cancellation or date change** refunds the entry's own line as usual: a refund belongs to a line, not to the registration.
- **Emails.** The payer gets the usual refund completed or failed email, which says the entry was paid for twice and doesn't change. The platform admins are told when it happens (`duplicate_payment` alert) and have nothing to do unless the refund fails, which puts it on the Stuck refunds page.
- **Where it shows.** The organizer's Refunds section marks it "Paid twice. The entry stays." The player's registration card shows only a refund of the entry itself.

`supabase/tests/checkout_holds.sql` covers it (H7, H8).

## Refunding part of a fee (#1281)

For players who were charged too much: they get part of the fee back and keep their places ([ADR 0046](../adr/0046-refund-part-of-a-fee.md)). A platform admin with `platform.refund.create` does it from the tournament's page (`/admin/tournaments/[id]`): choose the players, the amount each one gets and the reason. `refund_part_of_fee` queues one `overcharged` refund per player, all of them or none, and [the sweep](#the-refund-sweep-496) sends them like any other: one CHIP refund per checkout.

**It is refused** when:

- the tournament isn't published. A cancelled one refunds everything that is left.
- one of the players has no paid entry, their payment was charged back, or they have less than that left.
- one of the players has a refund that hasn't finished (`REFUND_ALREADY_QUEUED`), so pressing twice can't refund twice.
- a payout is being sent, or one was sent and the organizer's balance doesn't cover their share of the refunds. They then pay back what is missing first ([recording a repayment](./payout-flow.md#recording-a-repayment-991)).

**The commission** is worked out again on what the player ends up paying (`returned_commission`), and the difference goes back with the refund. RM30 back on RM80 at 7% takes it from RM5.60 to RM3.50. The RM2 minimum still applies, up to what the player paid.

**Afterwards** the player still has the rest of the fee to get back, so a cancellation or a refund for new dates returns that.

## Refunds made in the CHIP dashboard (#498)

**Decision:** a refund issued by hand from CHIP's merchant portal is **reconciled automatically**, and the platform admins are told after. CHIP signs the `payment.refunded` webhook, so it records money that really left; it can't move any itself.

When a refund success event matches no `refunds` row (`findRefundForPurchase`), the webhook calls `record_out_of_band_refund(purchase, chip refund id, amount, method)`, which works under the tournament lock:

| The refunded amount is | Booked against |
|---|---|
| Everything left to refund on the purchase | Every line with something left |
| What is left of one line | That line (the first by creation, then id, when several have the same amount) |
| Less than that, and the purchase has one paying player | Part of that player's line |
| Anything else | Nothing. CHIP doesn't say whose money it was, so the admins are alerted to correct it by hand |

Each line booked gets a `refunds` row with `reason = 'gateway_dashboard'` and no requester. They share one `checkout_refunds` row with the CHIP refund id, settled at once through `settle_refund`, so each `refund` ledger entry is exactly a cancellation refund's and the organizer's payout stops counting the money. CHIP's fee is booked with it. A redelivery matches the `checkout_refunds` row by its CHIP refund id and does nothing, unless it names a fee the first delivery lacked, and the function refuses an id it has already recorded.

- The **registration stays confirmed**, as after a cancellation refund. Whether a player refunded by hand keeps their seat is ops' call, and the admin email says so.
- The **player isn't emailed**: whoever refunded them in the portal is the one who told them.
- A refund **failure** with no matching row is still only acked and logged.
- The webhook no longer takes a new CHIP refund for a purchase's only refund when that refund was already settled by a different CHIP refund id; it records it as out-of-band instead.

Emails: **Refund made in the CHIP dashboard** (booked) and **Unrecorded CHIP dashboard refund** (not attributable) go to every platform admin, linking to the tournament's admin page.

## Resolved risks

These were the known gaps carried from implementation. All five are resolved; refund monitoring
beyond the stuck list and Sentry (#499) was closed as not planned. 5 is resolved by #498. 1 and 2 are resolved by #495. A refund
stuck in `pending` is no longer silent (4, resolved by #497): it shows on the admin dashboard. The
inline fan-out (3) is resolved by #496: refunds are fired by a scheduled sweep.

**Resolved:** the async settle path's one ops dependency is satisfied — `checkout/route.ts` sets no
`success_callback`, so refund callbacks arrive only via the **company-level** webhook, and that
subscription includes `payment.refunded`, `purchase.refund_failure`, and `purchase.pending_refund`.
If that subscription is ever narrowed, phase 4 dies silently.

1. ~~**`related_to` shape is unverified.**~~ **Resolved (#495).** A sandbox refund (2026-12-06) returned the refund Payment with `related_to: { type: "purchase", id: <purchase id>, reference: <purchase reference> }`. That matches CHIP's API reference, and `payment.refunded` delivers the same Payment object (see [chip-webhook.md](./chip-webhook.md)). `extractRelatedPurchaseId` (`webhooks/chip/route.ts`) accepts only that shape. Anything else is logged as `unrecognised related_to` and acked without settling, so the refund shows up as stuck rather than matched by guesswork. A `payment.refunded` event never falls back to `payload.id`, which is the refund Payment's own id. The refunded amount is read from `payment.amount`; the Payment has no top-level `amount`. The real payload is the test fixture in `src/test/chip-refund.ts`.
2. ~~**Synchronous `POST /refund/` response shape.**~~ **Resolved (#495), confirmed against a sandbox refund.** A completed refund returns the refund **Payment** (`type: "payment"`). Unlike what the API reference implied, it **does** carry a `status`: `"success"`. The in-flight case returns the **Purchase** (`type: "purchase"`, `status: "pending_refund"`). `isPendingRefund` discriminates on `type`. It used to check whether a `status` field existed, which sent every completed refund down the pending path to wait for the webhook. Anything that isn't a Payment is still treated as pending, so an unknown shape never settles a refund.
3. ~~**Inline fan-out / serverless timeout.**~~ **Resolved (#496).** The approval only queues refunds; the [refund sweep](#the-refund-sweep-496) fires them off the request in time-boxed, concurrency-capped chunks that a 5-minute GitHub Actions schedule drains. Remaining caveat: a CHIP refund call has no client-side timeout, so a hung call can still hold one sweep call past its budget; the claimed refund then surfaces on the stuck list after 15 minutes.
4. ~~**No automatic retry for stuck refunds.**~~ **Resolved (#497)** with an ops re-fire: stuck refunds are listed at `/admin/refunds` and flagged on the admin dashboard, and each can be retried. The claim skips refunds with `gateway_refund_id`/`processed_at`, and the retry checks the purchase at CHIP before re-POSTing. See [Stuck refunds](#stuck-refunds-and-the-re-fire-497). Still manual: the refund sweep (#496) fires each refund once and never retries it. It could take on stuck refunds too (with the re-fire's CHIP check) if hand-retrying becomes a chore.
5. ~~**Out-of-band CHIP-dashboard refunds.**~~ **Resolved (#498):** reconciled automatically against the purchase's registration lines, and the admins are emailed. See [Refunds made in the CHIP dashboard](#refunds-made-in-the-chip-dashboard-498).

Chargebacks (`payment.charged_back`, `payment.chargeback_reversed`) are routed out before the refund path and booked on their own (#916, see [payout-flow.md](./payout-flow.md#chargebacks-916)). The registration status is intentionally **left `confirmed`** (the enum has no `refunded` value; `tournament.status='cancelled'` + the `refunds`/`payments` ledger are the authoritative refund state).

**A charged-back player isn't refunded.** Their bank has already returned the money, so a refund on top would pay them twice. `is_payment_charged_back(payment_id)` is true while a line has a chargeback that hasn't been reversed, open or lost, and:

- approving a cancellation queues no refund for that line, and the cancellation email names the players who get no refund, or leaves out the refund promise when none of them does (#1250);
- a date change offers no refund (`RESCHEDULE_CHOICE_CLOSED: charged_back`);
- a refund already queued but not sent when the dispute arrives is never sent: the claim refuses it, and the sweep, the stuck list and the payout hold leave it out. The dispute is booked as usual. A refund already sent to CHIP is left alone, and the dispute is recorded without being booked.

If the dispute is then won, a queued refund is due again and the sweep sends it. A line the cancellation skipped has no refund row, so `record_chargeback_reversal` returns what is owed as `refund_by_hand_cents` and the admin alert says to refund it from the CHIP dashboard, which records it through [the path above](#refunds-made-in-the-chip-dashboard-498).

## Files

- `src/services/gateway/purchases.ts` — `refundPurchase` and `getPurchase`, which `fireRefund` calls; also exports `describePaymentMethod` for the emails.
- `src/services/chip/chip.ts` — `refundChipPurchase`, `chipRefundOutcome`, `isChipRefundEvent` (registration `chipOutcome` deliberately left untouched so refund events don't leak into registration settlement).
- `src/app/api/v1/admin/tournament-cancellations/[id]/route.ts` — approve → queue (RPC). Fires nothing.
- `src/app/api/v1/cron/refunds/route.ts` + `.github/workflows/cancellation-refunds.yml` — the refund sweep's trigger; `src/services/refunds/sweep.ts` — `sweepUnfiredRefunds` (time-boxed, concurrency-capped first fire).
- `src/services/refunds/fire.ts` — `fireRefund` (claim → optional CHIP reconcile → refund → sync settle); `src/lib/refunds/stuck-after.ts` — the stuck threshold.
- `src/services/refunds/stuck.ts` — `loadStuckRefunds`; `src/app/api/v1/admin/refunds/route.ts` (list) and `[id]/refire/route.ts` (retry); `src/app/admin/refunds/` — the Stuck refunds page; the admin dashboard's `stuck_refunds` count and banner.
- `src/app/api/v1/webhooks/chip/route.ts` — `handleRefundEvent` (correlate + async settle) and `handleOutOfBandRefund`; `src/services/refunds/out-of-band.ts` — `recordOutOfBandRefund` and its admin alerts; `supabase/migrations/0191_ledger_functions.sql` — `record_out_of_band_refund`.
- `supabase/migrations/0166_checkout_refunds_table.sql` — `checkout_refunds`; `0171_refunds_triggers.sql` — `trg_refunds_attach`; `0191_ledger_functions.sql` — `settle_refund`, `list_unfired_cancellation_refunds`, `claim_refund_fire`, `list_stuck_refunds`; `0192_ledger_triggers.sql` — `trg_refunds_booked`.
- `supabase/migrations/0169_refunds_table.sql`, `0170_refunds_functions.sql` (`review_tournament_cancellation`, which queues refunds on approve, `refund_fire_due`, `check_refund_line`), `0172_refunds_rls.sql` — "Players can view refunds of own registrations", "Org refund managers can view tournament refunds", "Platform admins can view refunds".
- `src/services/refunds/notify.ts` — `notifyRefundSettlement` (outcome emails); `src/services/chip/payment-method-label.ts` — `describePaymentMethod`.
- `src/lib/refunds/state.ts` — `refundState`, `registrationRefunds`, `refundableCents`.
- `0191_ledger_functions.sql` (`refund_part_of_fee`), `src/services/refunds/part-of-fee.ts`, `src/app/api/v1/admin/tournaments/[id]/refunds/route.ts`, `src/app/admin/tournaments/[id]/_components/RefundPartForm.tsx` — [refunding part of a fee](#refunding-part-of-a-fee-1281).
- `src/app/api/v1/me/registrations/route.ts` + `src/app/[locale]/my/tournaments/_components/RegistrationsClient.tsx` — player view; `src/app/[locale]/my/organizations/[orgId]/tournaments/[id]/_data/getTournamentManageData.ts` + `_components/TournamentManageClient.tsx` — organizer view.
- `supabase/tests/cancellation_review.sql` (queue on approve, idempotent queue, reject, payout block) and `refund_line.sql` (the line, its trigger, RLS).
- `src/app/api/v1/cron/tournament-requests/route.ts` + `.github/workflows/tournament-requests.yml` — closes unreviewed requests at the start and reminds admins; `src/services/tournaments/unreviewed-requests.ts`, `request-alerts.ts`. DB tests: `supabase/tests/registration_pause.sql`, `unreviewed_requests.sql`, `request_reminders.sql`.
- `supabase/tests/settle_refund.sql` — transaction-wrapped DB money-state regression test (queue-on-approve, mirrored ledger row, idempotent re-settle, failure-stays-pending, `newly_settled`/`newly_failed` once each, retry + payout reverses to zero, duplicate-refund guard). `supabase/tests/refund_writes.sql` F5 — a player reads their own cancellation refund, not another player's. `supabase/tests/refund_refire.sql` — stuck vs. in flight, the claim's refusals (settled / chip id / in flight / no purchase), and the list matching the claim. `supabase/tests/out_of_band_refunds.sql` — CHIP-dashboard refunds (single line, one line of several, a whole purchase, unmatched, redelivery). `supabase/tests/refund_sweep.sql` — the sweep's work list (grace period, order, limit; fired / settled / no purchase / not cancelled left out).

## Testing

- **DB**: `supabase/tests/partial_refunds.sql` (part of a fee), `supabase/tests/checkout_refunds.sql` (one CHIP refund per checkout) and `checkout_refunds_race.sql` (two sessions at once), `supabase/tests/settle_refund.sql`, `supabase/tests/refund_refire.sql` and `supabase/tests/refund_sweep.sql`. CI runs them with every other suite on each PR (#633); to run them locally, see [database-migrations.md](./database-migrations.md#tests). Each rolls back and prints `ALL SCENARIOS PASSED`.
- **Unit** (`npm run test`): refund cases in `webhooks/chip/__tests__/route.test.ts`, `admin/tournament-cancellations/[id]/__tests__/route.test.ts` (fires nothing), the sweep in `src/services/refunds/__tests__/sweep.test.ts` and `cron/refunds/__tests__/route.test.ts`, plus `src/services/chip/__tests__/chip.test.ts`. The re-fire: `src/services/refunds/__tests__/{fire,stuck}.test.ts`, `admin/refunds/**/__tests__/route.test.ts`, `src/app/admin/refunds/_components/__tests__/StuckRefundsClient.test.tsx`, and the dashboard tests.
