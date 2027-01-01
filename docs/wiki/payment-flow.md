# Payment flow

How a player pays to register for a tournament, end to end. Payments go through **CHIP** (gate.chip-in.asia), by **FPX or DuitNow QR**; there are no card or e-wallet payments. Checkout sends no `payment_method_whitelist`, so the CHIP brand's enabled methods decide what the payform offers: keep only those two switched on. Money state is enforced authoritatively in Postgres (SECURITY DEFINER functions + row locks) so concurrent webhooks, browser returns, and resumes can't corrupt it. For webhook signing/events see [chip-webhook.md](./chip-webhook.md). For money going back to players when a tournament is cancelled, see [refund-flow.md](./refund-flow.md).

One checkout can cover several players in the same tournament (#506): a guardian entering themselves and two dependents pays once, through one CHIP purchase. A single player is simply a cart of one. Why it is shaped this way: [ADR 0032](../adr/0032-one-checkout-attempt-per-chip-purchase.md).

## Data model

Three tables track a purchase (`0154_checkout_attempts_table.sql`, `0158_payments_table.sql`, `0149_registrations_table.sql`):

- **`checkout_attempts`**: one row per CHIP purchase. The payer (`payer_user_id`), the tournament, `total_gross_cents`, the CHIP purchase id (`gateway_transaction_id`, unique) and link (`checkout_url`), the `payment_method` CHIP reports, `due_at`, and the attempt's `status` (`payment_status`: `pending` → `paid` | `failed`). A cart never spans tournaments, so one purchase never pays two organisers.
- **`payments`**: one entry-fee line per player per attempt (#1112), pointing at its attempt (`checkout_attempt_id`), its registration and the fee row it was charged at (`tournament_id, entry_fee_id` → `tournament_entry_fees`), with that player's amounts (`gross/platform_fee/net`, `net = gross - platform_fee` by CHECK). Its `id` is a `bigint`. A line has **no state of its own**: a paid line is a line of a paid attempt, and the payer, method and times are the attempt's. Fee history and fee counts come from here, not from `registrations`. A refund or chargeback adds a `refunds` row and a ledger entry instead of changing a line.

### The ledger

Every movement of money into or out of the platform's CHIP account is one row of `ledger` (`0190_ledger_table.sql`, #1119): `type` (`ledger_entry_type`), a signed `amount_cents` (positive in, negative out, so a balance is a sum), the tournament and its **organizing** organization, and the source it books, one per type. The source row holds the CHIP id:

| `type` | Sign | Books | Points at | CHIP id on the source |
|---|---|---|---|---|
| `checkout` | + | a paid purchase, once (`uq_ledger_checkout`) | `checkout_attempt_id` | `gateway_transaction_id` |
| `refund` | − | a settled refund, for its line's gross, once (`uq_ledger_refund`) | `refund_id`, `payment_id` | `checkout_refunds.gateway_refund_id` |
| `payout` | − | a paid payout, for what CHIP says left, once (`uq_ledger_payout`) | `payout_id` | `gateway_payout_id` |
| `chargeback` | − | a charged-back line, once per dispute (`uq_ledger_chargeback_line`) | `chargeback_id`, `payment_id` | `gateway_chargeback_id` |
| `chargeback_reversal` | + | the same line, back, when the dispute is won | `chargeback_id`, `payment_id` | |
| `adjustment` | + | money an organizer paid back, with its `manual_reference` | | |
| `gateway_fee` | − | [CHIP's fee](#chips-fees-1283) on one purchase, refund, payout, dispute or bank account verification, once (`uq_ledger_gateway_fee`) | one of `checkout_attempt_id`, `checkout_refund_id`, `payout_id`, `chargeback_id`, `organization_bank_account_id` | |

The ledger is **append-only**: an entry records money that has already moved, so it has no status, and a correction is a new entry. Only `settle_checkout_attempt`, `settle_refund`, `record_out_of_band_refund`, `settle_payout`, `record_chargeback`, `record_chargeback_reversal`, `record_payout_adjustment` and `record_gateway_fee` write it (`0191_ledger_functions.sql`, `0196_pending_gateway_fees_functions.sql`), each in the transaction that changes its source. A `gateway_fee` can come later. Two commit-time triggers tie a source to its entry (`0192_ledger_triggers.sql`): a refund is processed exactly when a refund entry for its own line is booked at `processed_at` (`trg_refunds_booked`), and a payout is paid exactly when a payout entry points at it (`trg_payouts_booked`). `tournament_payout_summary` (`0194_ledger_views.sql`) sums the ledger, `gateway_fee` aside, against each paid line's commission split: a refund or chargeback reverses the line's whole split, a reversal undoes a chargeback, payouts drain and adjustments refill `net_payout_cents`. Organization staff with `payment.read` see their tournaments' entries except CHIP's fees; admins with `platform.payment.read` see all (`0193_ledger_rls.sql`). `supabase/tests/ledger.sql` covers the CHECKs, the uniques and both triggers.
- **`registrations.status`** (`registration_status` enum, #1110): `pending_payment` → `confirmed` | `cancelled`; plus `withdrawn` (the player took the refund after a change of dates; final, see [reschedule-flow.md](./reschedule-flow.md)). A `cancelled` registration says why in `cancellation_reason` (`registration_cancellation_reason` enum: `payment_failed`, `payment_expired`, `checkout_superseded`); the old `failed_payment` status is `cancelled` + `payment_failed`, and `cancelled_payment` is `cancelled` + `payment_expired` or `checkout_superseded`. Key timestamps: `created_at` (when the player first registered; was `registered_at`), `confirmed_at`, `cancelled_at`. `cancellation_reason` is set exactly when the status is `cancelled`, and `cancelled_at` when it is `cancelled` or `withdrawn`, so anything that cancels a registration must stamp both and anything that revives one must clear them. `entry_fee_id` points at the registration's row of `tournament_entry_fees` (was the `fee_tier` enum) and moves on retry; `current_payment_id` points at the registration's live line item. Entry order (rosters, exports, the public list) is `confirmed_at, created_at, id`. Reads of the players who will play go through the `active_registrations` view: confirmed, in a tournament that isn't cancelled.

**Payer and participant are different columns (#708).** `registrations.player_id` is the participant, the person who plays: a `players` row, which may have no account (#1000). `checkout_attempts.payer_user_id` is the payer's account, whose money it is; a line reaches it through its attempt (`payments!current_payment_id(...checkout_attempts!checkout_attempt_id(payer:users!payer_user_id(…)))`). A guardian or helper paying for a dependent is the payer of every line. Anything that follows the money reads the payer: the refund ledger row, the refund outcome email and the admin stuck-refunds list. The "You're registered" email is about the seat, so it goes to the participant. `registrations.registered_by` used to repeat it and was dropped in #958.

There is **no `expired` status** in either the attempt's or the registration's enum — expiry is `cancelled` with reason `payment_expired` (see [Expiry](#expiry-no-chip-event)). CHIP's *purchase* status does have `expired` (reachable because we send `due_strict`), but it never maps to a settlement outcome: `chipOutcome()` leaves it `pending` so the app-owned expiry path produces reason `payment_expired` rather than `payment_failed`.

Two consequences of that three-value enum worth knowing before reading `status` for anything:

- **An expired attempt is derived, never stored.** The attempt stays `pending`, and the registrations are `cancelled` with reason `payment_expired`. The attempt is deliberately left `pending` so a late `paid` can still rescue it — adding an `expired` value would mark as final a row that must stay settleable.
- **Nothing on the ledger is changed or deleted.** A chargeback reversal (`record_chargeback_reversal`) adds a `chargeback_reversal` entry for each line the dispute booked, which cancels the loss in every figure (see [payout-flow.md](./payout-flow.md#chargebacks-916)).
- **`failed` is not only genuine declines.** `start_checkout` also marks a *superseded* attempt `failed` when the payer abandons and starts again (see [Resume & retry](#resume--retry)). So a payment-failure rate computed straight off `status='failed'` overcounts. A superseded attempt is one whose registrations now point at a newer attempt's lines.

### CHIP's fees (#1283)

CHIP's fee on each payment, refund, payout and bank account verification is a `gateway_fee` entry, so the ledger matches the real CHIP balance ([ADR 0047](../adr/0047-gateway-fees-in-the-ledger.md)). It is our cost: it never touches an organizer's balance, and organizers can't see it. `record_gateway_fee` (`0196_pending_gateway_fees_functions.sql`) is the only writer.

| Source | Where CHIP names the fee | When it is booked |
|---|---|---|
| Payment | `payment.fee_amount` on the purchase (`chipFeeCents`) | With the payment, by the webhook or the register page. |
| Refund | `payment.fee_amount` on the refund Payment | With the refund: CHIP's answer, the webhook, or a refund made in the CHIP dashboard. One fee per CHIP refund, however many players it covers. |
| Payout | `fee` on the transfer in `GET /send/send_limits` | By the daily job. The transfer is the one whose `send_instruction_id` is the payout's. If CHIP leaves that out, it is matched by amount and time (from an hour before the send to a day after it settled), and if several fit, only when their fees are the same. |
| Bank account verification | `account_verification_fee` in `GET /send/accounts` | When CHIP accepts the registration, at the price then. No tournament. |

**A fee that isn't known yet never holds anything up.** The payment, refund, payout or registration goes through, and its source is added to `pending_gateway_fees` in the same transaction. The daily job (`/api/v1/cron/gateway-fees`, `sweepMissingGatewayFees` in `src/services/gateway-fees/sweep.ts`) asks CHIP about each of them once a day and books what it finds. A redelivered webhook that names a fee the first one lacked books it too.

**Charged nothing, or not known yet?** A 0 on a payment or refund stays pending for 7 days, because CHIP doesn't say when it fills the fee in, and then counts as no fee: the row goes and there is no entry. A 0 in CHIP's transfer list or price list counts at once. After 30 days the job stops asking and logs how many are left (`Gateway fees: … still unknown`). CHIP has no way to look up a refund, so the job goes by what it last said about one.

**CHIP hasn't confirmed** whether `fee_amount` is filled in when `purchase.paid` and `payment.refunded` arrive, whether a chargeback has a fee, or whether a rejected or repeated verification is charged. Chargebacks have no fee entry until it does.

## Pricing (commission math)

`compute_registration_amounts(amount, commission_rate, commission_min_cents)` (`0159_payments_functions.sql`) is the single source of truth for each line's amounts. The player pays the entry fee and nothing more; MCT's commission comes out of the organizer's share (#851). The rate and the minimum are the tournament's own terms (`tournament_details.commission_rate` / `commission_min_cents`), fixed when it was published (see [Commission schedule](#commission-schedule)); the rate can have two decimal places. `numeric` is exact, so 7.5% of RM25.01 (187.575 sen) is 187 sen:

```
platform_fee = 0 when amount = 0, else
               max(commission_min_cents, floor(amount * commission_rate / 100))
                                                       -- MCT's commission, rounded down to the sen, at least the minimum
gross        = amount                                  -- what the player is charged
net          = amount - platform_fee                   -- what the organizer nets
```

The minimum is per entry: at 7% / RM2, a RM25 entry pays RM2 (not RM1.75) and a free one pays nothing. A plan's minimum can't be above the lowest paid entry (`min_paid_entry_cents()`, RM5), so net is never negative.

**What each side sees.** At checkout (`RegisterForm.tsx`) the player sees one line per entry fee and the total: there's no processing fee line (#852). The organizer sees the commission and what they receive per tier in the wizard's Fees and Review steps (`FeesStep.tsx`, `ReviewStep.tsx`, at the rate in effect and any scheduled change), and on the manage page once the tournament is published, at its own fixed rate (`TournamentManageClient.tsx`, #853). Organizer Agreement §3 promises the rate, the rounding and the rules for changing it, and the Terms tell players they pay the entry fee and nothing more (#854).

### Commission schedule

Platform admins change the commission through a schedule, one per pricing plan (#856, #1101: `commission_rates` and its functions in `29*_commission_rates_*.sql`), never by editing a tournament:

- `commission_rates` holds one row per change: its `plan`, `rate`, `min_cents` (the minimum commission per paid entry), `effective_at`, who scheduled it, and who cancelled it if anyone did. The migration seeds standard at 7% and sports_body at 5%, each with a 200 sen minimum. `commission_rate_at(plan, at)` is the plan's change in effect at a moment: the latest uncancelled change for that plan effective at or before it.
- `schedule_commission_change(plan, rate, min_cents, effective_at, admin_id)` and `cancel_commission_change(id, admin_id)` are server-only and refuse anyone without `platform.commission.schedule` / `platform.commission.cancel` (`COMMISSION_FORBIDDEN`, 42501). A rate runs from 0 to 99.99 with at most 2 decimal places, and the minimum from 0 to the lowest paid entry, `min_paid_entry_cents()` (`INVALID_COMMISSION_RATE`). Terms already in effect are refused (`COMMISSION_RATE_UNCHANGED`).
  - Only one change per plan can be pending at a time (`COMMISSION_CHANGE_PENDING`): cancel it before scheduling another on that plan. So "increase" always means higher than the terms in effect now.
  - An increase, a higher rate or a higher minimum, takes effect at least 90 days (90 × 24 hours) after it's scheduled (`COMMISSION_INCREASE_TOO_SOON`). A lower rate with a higher minimum is still an increase. A form offering calendar dates at 00:00 Malaysia time has to offer the first midnight that is still 90 full days away.
  - A reduction takes effect at any time. A NULL date, or one in the past, means now; the stored `effective_at` is never earlier than when the change was made.
  - Only a change that hasn't taken effect can be cancelled (`COMMISSION_CHANGE_IN_EFFECT`).
- **A tournament's terms are fixed when it leaves draft** (#1103). The `fix_commission_rate` trigger writes the rate and minimum of the organization's latest pricing plan in effect then (`commission_rate_at(plan, now())`) into `tournament_details.commission_rate` / `commission_min_cents`, and refuses any change to them afterwards (`COMMISSION_RATE_FIXED`), whether or not anyone has registered. Publishing needs a pricing plan (`NO_PRICING_PLAN`). A draft has no terms, and `trg_tournament_details_commission_fixed` checks at commit that terms are set exactly when the tournament isn't a draft. A change therefore applies only to tournaments published after it takes effect. The manage page shows the fixed terms, and the edit wizard previews with them.
- **Admin page** (#857, #1101): `/admin/commission` shows each plan's terms in effect, its pending change with a Cancel button, and the history of every plan. Its form picks a plan (the minimum starts at that plan's current one) and sends `{ plan, rate, minimum, effective_date }`, the minimum in RM, to `POST /api/v1/admin/commission-changes`, and the date takes effect at 00:00 Malaysia time (`effectiveInstant` in `src/lib/commission/rate.ts`). For an increase it offers dates from `earliestIncreaseDate`, the first midnight at least 90 full days away. Cancelling is `POST /api/v1/admin/commission-changes/[id]/cancel`, where the id is the change's number. Both routes answer a non-admin with 403, turn the function's refusals into 409s, and are attributed as `admin.commission.schedule` / `admin.commission.cancel`.
- **Organizer emails** (#858, `src/services/commission/notify.ts`): once a change is scheduled, the route emails `commission-change.html` to every owner and admin of an approved, undeleted organization on that plan, each address once, with `afterResponse` (`notifyCommissionChange`). Cancelling sends `commission-change-cancelled.html` to the same list. Each email gives the plan's terms in effect before the change and the new ones, naming the minimum whenever it isn't zero. There is no queue or retry: changes are rare and the list is short. A failed send is logged (and so reaches Sentry), and the admin follows it up by hand.

### Pricing plans

Each organization is on one pricing plan (#1058): `standard`, or `sports_body` for a sports body verified when its application is approved. Its plan is the latest `organization_pricing_plans` row (append-only, #1092): `review_organization_application` writes the first one at approval, and `set_organization_pricing_plan` (platform admins, `platform.org_pricing_plan.update`) adds later ones. Owners and admins read their own organization's plan (`pricing_plan.read`). The tournament wizard looks up the plan (`loadOrganizationPlan` in `src/services/organizations/pricing-plan.ts`, standard when none can be read) and shows that plan's terms: the rate, the minimum per paid entry, and any scheduled change (`loadCommissionTerms(plan)`). Its Fees and Review previews compute the commission as `max(min_cents, floor(amount × rate / 100))` on a paid entry and nothing on a free one (`commissionCents` in `src/lib/commission/amounts.ts`). The launch promotion is two changes an admin schedules on standard: down to 5% at launch, and back to 7% when it ends. A platform admin changes an approved organization's plan on its application page, `/admin/applications/[id]` (#1063): the Pricing Plan card lists the plans it has been on with the reason for each change, and **Change plan** needs a reason (`POST /api/v1/admin/organizations/[id]/pricing-plan`, attributed as `admin.org_pricing_plan.update`). `notifyPricingPlanChanged` then emails the organization's owner and admins `pricing-plan-changed.html`, each in their language, saying it applies only to tournaments published from now on. Showing the plan on the organizer dashboard is #1067.

An attempt's `total_gross_cents` is the sum of its lines' `gross`. A cart's payout to the organiser is exactly what the same players would have produced checking out separately (`supabase/tests/checkout_attempts.sql` C10).

## Happy path

1. **Register page** — `/tournaments/[slug]/register` lists the caller and every dependent they can register ("Who is playing?"). Each ticked player gets their own fee tier, eligibility message and missing-details prompt, and the summary shows each line and the running total. A player who is already registered, aged out, or has someone else's payment in progress is shown but can't be ticked. An ineligible player can be left out with one click rather than dead-ending the cart. `?participant=<id>` (repeatable) preselects players.
2. **Checkout** — `POST /api/v1/tournaments/[slug]/checkout` (`src/app/api/v1/tournaments/[slug]/checkout/route.ts`) with `items: [{ entry_fee_id, participant_id? }]` (at most 10; a single `{ entry_fee_id, participant_id? }` body also works) and `total_cents`. `entry_fee_id` is the tournament's `tournament_entry_fees` row; the request carries no tier (#1111). `total_cents` is the total the page showed. It never sets the price, only stops a higher one being charged unseen. Auth required. Every participant other than the caller is checked with `can_act_for()`. Then every item is checked against that player's own profile: the fee is one of the tournament's (else 400 `INVALID_FEE_TIER`), under-18 refusal for a player with an account (`checkParticipantAge`, 422 `UNDER_18`, #711), restrictions, tier eligibility and FIDE and national rating IDs (the national one of the tournament's `venue_country`, #1247) (`_lib/eligibility.ts`). If anything fails, the whole cart is refused: a one-item request keeps that item's own code and status; a cart answers 422 `CART_INVALID` with `items: [{ participant_id, code, message }]` so the page can point at the right row. A confirmed or withdrawn registration refuses the cart the same way (`ALREADY_REGISTERED`).
3. **Create** — `start_checkout(payer, tournament, items, shown_total)` (`0155_checkout_attempts_functions.sql`), under the tournament row lock: re-checks that registration is open (published, a deadline set, and `now()` before `registration_closed_at`, else `TOURNAMENT_NOT_OPEN`, which the route answers with 422 `REGISTRATION_CLOSED`; #1003), runs `assert_participant_not_self_managed_minor`, `assert_payer_acts_for` and `assert_participant_profile_complete` (`PROFILE_INCOMPLETE`, #1199) for each player, supersedes the attempts the players' registrations are on, then inserts one attempt and, per player, resumes or inserts the registration (`pending_payment`, pointing at the chosen fee row) and inserts its line item. While a cancellation request is pending, a trigger on `checkout_attempts` refuses the insert under the same lock (`REGISTRATION_PAUSED`, 422; the route checks it first), and a payment already started can still finish (#1186; see [refund-flow.md](./refund-flow.md#cancellation-requests-1108)).

   **Prices come from the fee table, not the route.** Each player's fee row must be the tournament's (`INVALID_CART`) and the player must meet its conditions, else `FEE_NOT_ELIGIBLE`, which the route answers with 422 `FEE_NOT_ELIGIBLE`: `titled_players` needs a FIDE title in `titles`; `rating_based` needs the rating the tournament is rated on (the FIDE list for its time control if FIDE-rated, else national if national-rated, else FIDE then national) within `min_rating..max_rating`, and an unrated player qualifies only for a tier with no `min_rating`; `age_based` uses the whole-year age by `age_cutoff`, `min_age` inclusive and `max_age` exclusive; `nationality` needs the fee's country; `oku` needs an approved OKU card (`oku_verified`). A player who qualifies for none of them pays `standard`. The price is `amount_cents`, less `early_bird_discount_cents` before `early_bird_until`, plus `late_fee_cents` from `late_from`, fixed on the line. If the total is now higher than the one the payer was shown (the early bird ended, or the late fee started, while the page was open), it raises `PRICE_CHANGED` and nothing is written; the route answers 409 `PRICE_CHANGED` with the new `total_cents` and `now`, and the form shows the new price and waits for the payer to confirm again. A lower total goes through. Continuing a live attempt keeps the price it was started at. Commission is the tournament's fixed terms (`tournament_details`). The route still runs the restriction and tier checks first, so a player gets a specific message rather than the database's code; the CHIP line names the standard fee "Early Bird" while its early bird runs. Capacity is all or nothing: the `check_tournament_capacity` INSERT trigger checks new registrations, a final `count_taken_seats` covers resumed ones, and a cart that doesn't fit rolls back with nothing created. The route answers 422 `CAPACITY_FULL`: "Tournament is full", or, when some spots are left but fewer than the cart's players, how many are left (#1216). The refused cart's own seats are mixed into the database's count, so the route counts again with `count_taken_seats`, and leaves out seats held by the payer's earlier attempt that this cart would have replaced.
4. **Initiate CHIP** — `payForCheckout()` (`_lib/purchase.ts`) builds one CHIP purchase with **one product line per player** (`<tournament> · Player: <name> · <Tier> entry`, at that line's gross), `client.email` (the payer), `reference = attempt id`, success/failure redirects to `/register/success|failure?checkout=<attempt id>`, a `cancel_redirect` to `/register`, and a `due` (purchase expiry, see below), and hands it to `createChipPurchase()` (`src/services/chip/chip.ts`). It stores the purchase id and link on the attempt and returns the `checkout_url`. The browser is sent to CHIP.
5. **Settle (webhook)** — CHIP calls `POST /api/v1/webhooks/chip` (`src/app/api/v1/webhooks/chip/route.ts`). It verifies the RSA signature over the raw body, finds the attempt by `gateway_transaction_id` (falling back to `reference`, the attempt id; `findCheckoutAttempt`), maps the event via `chipOutcome()`, and calls `settle_checkout_attempt()`.
6. **Confirm** — `settle_checkout_attempt(attempt_id, paid, amount_cents)` takes a share lock on the tournament, then locks the attempt (the order `start_checkout` uses), then:
  - `paid=true` → if the attempt isn't paid yet and `amount_cents` matches `total_gross_cents`: the attempt becomes `paid` (with `payment_method`), the purchase is booked as one `checkout` entry on the [ledger](#the-ledger) for its total (none for a free one), and every registration not yet confirmed becomes `confirmed` (+`confirmed_at`), pointing `current_payment_id` at its line. That includes registrations whose attempt was superseded or expired in the meantime: the **"real money wins"** guarantee. A mismatch changes nothing and returns `amount_mismatch` for ops to reconcile. A paid attempt is a no-op (idempotent).
  - `paid=false` → only a still-`pending` attempt fails; each registration becomes `cancelled` (`payment_failed`) **only if** that line is its current payment.
  - **Late payments** (#1003). The tournament lock makes the settle wait for a cancellation or reschedule approval that is updating the tournament, so it sees the outcome:
    - on a **cancelled** tournament, each registration it newly confirms with a paid line above zero gets a `tournament_cancelled` refund in the same transaction (`refund_queued`), and the refund sweep sends it as it does the others ([refund-flow.md](./refund-flow.md));
    - while an **approved reschedule**'s choice window is open, a registration confirmed from an attempt created before the approval gets a keep-or-refund choice row (`reschedule_choice_opened`, with `reschedule_request_id`);
    - a paid line whose registration was **already confirmed** on another payment changes nothing about the registration and is reported as `duplicate_payment` with `duplicate_registration_ids`. A `duplicate_payment` refund of that second line is queued in the same transaction (#1006); see [refund-flow.md](./refund-flow.md#an-entry-paid-for-twice-1006).
7. **Follow-up** — the settling paths that talk to CHIP (the webhook and the return-page reconcile) hand the result to `followUpCheckoutSettlement()` (`src/services/checkout/follow-up.ts`), and the free-cart settle sends its own confirmations. `notifyRegistrationsConfirmed()` (`src/services/registrations/notify.ts`) emails about the registrations in `newly_confirmed`, however the settles race, except ones refunded because the tournament was cancelled. Each address gets one "You're registered" email per checkout, listing the players it covers (#1228). A late reschedule choice gets the same "tournament rescheduled" email the approval sent (`notifyLateRescheduleChoices`), and a duplicate payment emails the platform admins (`duplicate_payment` alert). Best-effort: a failed send is logged and never fails the settle (#119).

The single-registration forms `create_registration_with_payment`, `start_new_payment_attempt` and `settle_registration_payment` are test helpers in `supabase/tests/_helpers.sql` (`test.*`) since #1003; the schema has only the cart functions.

**A free cart** (every line RM0.00) never goes to CHIP: the route settles the attempt as paid with `payment_method = 'free'` and sends the browser to the success page. A free line inside a paid cart is simply a 0 line on the purchase.

## Outcome mapping

`chipOutcome(status?, eventType?)` (`chip.ts`) is shared by the webhook and, through `getPurchase()` (`src/services/gateway/purchases.ts`), the return-page resolver, so they can't drift:

- **paid**: status `paid`, or event `purchase.paid` / `purchase.captured`.
- **failed**: status `error` / `cancelled`, or event `purchase.payment_failure` / `purchase.cancelled`.
- **pending**: everything else (`created`, `hold`, `viewed`, `pending_*`, …).

## Browser return (reconciliation)

The CHIP redirect to `…/register/success?checkout=<attempt id>` or `…/register/failure?checkout=<attempt id>` can land _before_ the webhook. Both pages call `loadPaymentReturn` (`src/app/[locale]/tournaments/[slug]/register/_lib/paymentReturn.ts`), which uses `resolveCheckoutState(attemptId, callerId)` (`_lib/resolvePaymentState.ts`):

- only the attempt's payer sees it; anyone else gets "No registration found";
- a paid attempt short-circuits to `confirmed`;
- otherwise it fetches the live purchase via `getPurchase()` and settles through the **same** `settle_checkout_attempt` the webhook uses, so the page is authoritative even if the webhook is late or missing. A failed attempt is reconciled too, because a payer can retry on the same CHIP purchase after a decline;
- past the hold, a purchase CHIP still reports as open expires the cart (`expire_stale_pending_payments`);
- it degrades to `pending` on any CHIP/network error (never claims a false result).

The page lists every player on the attempt: "You, Kai and Lia are now registered", or "the registrations for you and Kai are not yet confirmed" with a **Try Again** link that preselects the same players. Links from before #506 carry `?participant=<id>` instead and still resolve one registration through `resolvePaymentState(tournamentId, participantId)`, which reconciles that registration's attempt the same way.

The third redirect, `cancel_redirect` ("Return to seller" on the CHIP checkout), is different: it points at `…/register` and **does not reconcile or cancel anything**. CHIP does not treat it as an abandonment — the purchase stays payable and the seats stay held for the remainder of the window. The register page only reads (`loadCartState`, `_lib/cart.ts`), so the payer sees `PaymentInProgress` with every player on the attempt, the same link and the lock countdown; the hold is released by the normal time-based expiry below, not by returning.

## Resume & retry

When the payer checks out again and some of the players have registrations already, the route looks at the attempts those registrations are on while their hold is **live** (`pending_payment` on a pending attempt whose `due_at` hasn't passed):

- **Someone else's live attempt** (another guardian, or the player themselves) → `409 PAYMENT_IN_PROGRESS` naming the player, with `unlock_at`. Nothing is superseded.
- **Your own live attempt with a link, for exactly this cart** (same players, same fee rows) → the **same** saved `checkout_url` comes back: **no** timer reset, **no** new purchase, **no** CHIP cancel.
- **Your own live attempt with a link, for a different cart** → `409 PAYMENT_IN_PROGRESS` with `unlock_at`: who's playing and their fees are locked until the hold lapses. A one-player cart keeps the old wording about the tier. This prevents seat-hold hoarding (the hold can't be extended by resuming) and silent tier swaps.
- **A live attempt with no stored link** (an earlier purchase-create failed) isn't really in progress, so the route starts afresh.

Otherwise (lapsed pending, `cancelled`, or new players) the route calls `start_checkout`, which:

1. **supersedes** the pending attempts the cart's registrations are on, as a whole: the attempt and its pending lines become `failed`, so their webhooks can't settle the live attempt (a late `paid` still can: real money wins). A registration on a superseded attempt that the new cart leaves out is released to `cancelled` with reason `checkout_superseded`, so it doesn't keep holding a seat;
2. **appends a fresh attempt** with a fresh line per player (the ledger is append-only — old rows are never reset or re-priced), points each `current_payment_id` at its new line, with a new `due_at` (a new hold window). `created_at` is left alone: it is when the player first registered;
3. returns the superseded CHIP purchase ids, which the route **cancels** (`cancelPurchase`, best-effort double-charge guard) before creating the new purchase.

A concurrent double-submit that hits the `UNIQUE(player_id, tournament_id)` constraint (`23505`) is retried once from the top, so it finds the winner's attempt and either reuses its link or refuses with `PAYMENT_IN_PROGRESS`.

## Capacity & the reservation hold

`assert_tournament_capacity()` (`003`) locks the tournament row `FOR UPDATE` and counts `confirmed` seats **plus** `pending_payment` seats whose current line is on a `pending` attempt that hasn't reached its `due_at` (`count_taken_seats()`). A seat whose payment was charged back stops counting once the dispute is closed as lost (see [payout-flow.md](./payout-flow.md#chargebacks-916)). A tournament with no `max_participants` has no limit and is never full. `start_checkout` sets `due_at` to `now() + checkout_hold_interval()` (10 minutes), the one definition of the hold, and returns it. So an abandoned checkout stops consuming capacity when its `due_at` passes, with no scheduler — the seats free themselves. Capacity is enforced only in Postgres; there is no JS pre-check (it would double-count lapsed holds). `start_checkout` holds the same lock for the whole cart, so the registrations it inserts see each other, and a cart that doesn't fit is rolled back whole.

The same count is the floor for capacity itself: `guard_tournament_seats_taken` refuses an update that lowers `max_participants` below it (#591). Settlement doesn't re-check capacity, so without the floor, holds taken under a higher capacity would all confirm past a lowered one. The UPDATE's own row lock serializes it against `assert_tournament_capacity`'s `FOR UPDATE`, so a hold and a decrease can't both slip through; `supabase/tests/tournament_capacity_floor_race.sql` runs the two in parallel sessions.

## Expiry (no CHIP event)

The 10-minute hold frees _capacity_ but never terminalizes the rows, and CHIP emits **no `purchase.expired` event** (see [chip-webhook.md](./chip-webhook.md)), so expiry is **app-owned and time-based**:

- **CHIP `due` + `due_strict`** — the route sets `due` to the attempt's `due_at`, as `start_checkout` returned it, **and `purchase.due_strict: true`** on the purchase it creates, so the checkout link becomes unpayable when the hold lapses — closing the overbooking / double-charge window at the source. `due_strict` is load-bearing: without it CHIP merely flips the purchase to `overdue` and keeps accepting payment, leaving a live link against released seats. With it the purchase reaches `expired`. Note `due` is top-level on the request while `due_strict` sits inside `purchase`.
- **Terminalization** — `expire_stale_pending_payments(p_tournament_id, p_registration_id, p_player_id)` moves `pending_payment` registrations whose attempt has reached its `due_at` (or that have no attempt) to `cancelled` (`cancellation_reason='payment_expired'`), using `FOR UPDATE SKIP LOCKED`. **A cart expires as a unit**: expiring one registration also expires the others whose current line is on the same attempt (they share its `due_at`). It **leaves the attempt and lines `pending`** so a late `paid` webhook can still rescue them, and returns the affected `registration_id`s.
- **Single window** — the attempt's `due_at` governs the CHIP `due`, the seat hold, resume "is-live" (`_lib/cart.ts`, the checkout route, `resolvePaymentState`), and this expiry. There's no separate longer expiry buffer: even if a read path expires a cart the instant the hold lapses, its lines are left `pending`, and a late `paid` (only possible before `due`) settles them to `confirmed` anyway — **real money wins** (see [Confirm](#happy-path)).
- **Trigger = lazy on read** (no cron). The sweep runs, scoped, before the read:
  - per-registration on the return pages (after the CHIP reconcile, so a late payment is caught first);
  - per-tournament in `getTournamentManageData` (organizer roster);
  - per-user in `GET /api/v1/me/registrations` (My Tournaments list). Bulk sweeps skip the CHIP cancel — `due` already makes links unpayable.

`expire_stale_pending_payments` called with no scoping args sweeps everything, so it doubles as a future backstop for rows never read again. None is scheduled today. The project's only schedulers are GitHub Actions workflows that POST cron routes (refunds, payouts, FIDE ratings); there is no `pg_cron`, and no workflow calls this sweep.

## My Tournaments

`GET /api/v1/me/registrations` adds `paid_with` to each registration: the other players (yours or your dependents) whose current line is on the same attempt. The list shows "Paid together with Kai Kid and Lia Kid" under each of them.

## Regression testing

Three layers, cheapest first. **A** and **B** both run in CI on every PR into `staging` or `master` (`.github/workflows/tests.yml`); run them locally when touching the money paths. Run **C** before a release or when changing the CHIP integration.

### A. Automated suite — `npm run test` (vitest)

Mocks the Supabase RPCs and the CHIP client, so it exercises the route/handler logic, **not** the SQL.
Key files and what each pins down:

- `…/webhooks/chip/__tests__/route.test.ts` — signature verify (valid / quoted-key+`\n` / missing key → 401), attempt lookup by purchase id then reference, `paid` settle + amount and method forwarding, intermediate event → ack, no-match → ack 200, lookup or settle error → 500 (CHIP retries), one confirmation email notification per checkout with every newly confirmed registration, refund events matched through `findRefundForPurchase`.
- `…/tournaments/[slug]/checkout/__tests__/route.test.ts` — one player and carts: one `start_checkout` call with every item, one CHIP product line per player, redirects keyed on the attempt, `due_strict`, free cart settled without CHIP, per-item `CART_INVALID`, already-registered players named, live attempt reused for the same cart and locked for a different one, another payer's attempt left alone, superseded purchases cancelled (and a cancel failure tolerated), every `start_checkout` refusal mapped, the `23505` race retried once, CHIP-create failure → `503`, rate limit, identity and audit actor, under-18 refusal.
- `…/register/_lib/__tests__/resolvePaymentState.test.ts` — return-page reconcile for one registration and for a cart: paid/error/pending at CHIP, `payment_failed` rescue, amount mismatch stays pending, expiry (one registration, and a cart as a unit), network error degrades to pending, someone else's checkout shows nothing.
- `…/register/_components/__tests__/RegisterForm.test.tsx` — one player as before, plus the cart: who can be ticked, the running total, the items body, leaving a player out, and the server's per-player reasons.
- `services/refunds/__tests__/fire.test.ts`, `correlate.test.ts` — a partial refund for one line of a shared purchase, the reconcile arithmetic, and matching refund events to refund rows.
- `…/me/registrations/__tests__/route.test.ts`, `services/payments/__tests__/fees.test.ts` — list sweep, `paid_with`, and commission math.

### B. DB money-state scenarios — `supabase/tests/settle_registration_payment.sql`, `checkout_attempts.sql` and `checkout_holds.sql`

The vitest layer can't reach the settlement/supersession/expiry SQL (it mocks the RPCs), so the money-loss-critical paths are covered here. CI's **Run database tests** job builds a database from `supabase/migrations` and runs it with the other suites (#633). To run it locally, see [database-migrations.md](./database-migrations.md#tests). Both build throwaway fixtures and are wrapped in `BEGIN … ROLLBACK`, so they **persist nothing**; each prints `ALL SCENARIOS PASSED` or `RAISE`s on the first failure.

`settle_registration_payment.sql` checks single checkouts, through the one-registration test helpers:

- **S1** decline (`paid=false`) then retry-success on the **same** payment → `confirmed`/`paid` (the "real money wins" fix).
- **S2** supersede A with B via `start_new_payment_attempt`, then a late `paid` for A → `confirmed`, `current_payment_id` points at A.
- **S3a** duplicate `paid` is idempotent. **S3b** amount mismatch leaves it `pending_payment`/`pending` + `amount_mismatch=true`. **S3c** a stray late failure never overrides a `paid` row.
- **S4** a stale hold expires to `cancelled` (`payment_expired`) while the payment stays `pending`. **S5** a late `paid` then rescues that just-expired registration.
- **S6** two paid attempts on one registration: only the first reports `newly_confirmed` (S1, S3a and S3b also assert it), so the confirmation email is sent once.

`checkout_attempts.sql` checks carts (a guardian, herself and two children):

- **C1** one attempt, three lines, total = sum, payer on every line. **C2** one paid settle confirms all three, once. **C3** a short payment confirms nothing.
- **C4** decline, retry, and a late `paid` on the superseded attempt rescues all three. **C5** a 3-seat cart against 2 free seats creates nothing.
- **C6** expiring one registration expires the cart, and a late `paid` rescues it. **C7** a retry that drops a player releases them, and the old attempt's failure can't touch the new one.
- **C8** a refund for one player returns that line only. **C9** refused carts write nothing. **C10** payout totals match separate checkouts. **C11** a free line settles with the paid ones. **C12** the functions are server-only.

`checkout_holds.sql` checks the hold and late payments (#1003):

- **H1** a seat is held until `due_at`, a retry keeps `created_at`, and a lapsed hold frees the seat and is expired. **H2** a draft refuses; with no `max_participants` a tournament is never full. **H3** a closed or cancelled tournament refuses `start_checkout`. **H4** schedule items need both dates.
- **H5** a late `paid` on a cancelled tournament queues a refund. **H6** a late `paid` in a reschedule window opens a choice for a checkout started before the approval only. **H7** a second paid line for a confirmed registration returns `duplicate_payment`, queues its refund and holds the payout until it settles. **H8** a cancellation after that refunds the entry's own line too, once each.

### C. End-to-end manual (CHIP sandbox)

Drive a real checkout and inspect the rows (`registrations.status`, `payments.status`, `checkout_attempts.status`). Steps:

1. **Happy path** — register → pay on CHIP → land on `/register/success`. Expect `confirmed`/`paid` (webhook **and** the return-page reconcile agree).
2. **Cart** — as a guardian, tick yourself and two dependents → one CHIP purchase with three lines → pay. Expect three `confirmed` registrations, one `paid` attempt, one confirmation email to you listing the three fees and the total (#1228), and "Paid together with …" on My Tournaments.
3. **Decline → retry** — on the CHIP payform, fail once (choose the failure outcome on the FPX test bank) then retry successfully on the **same** purchase. Expect `confirmed`/`paid` — verifies CHIP allows same-purchase retry (the premise of S1).
4. **Cancel on CHIP** — start checkout, cancel on the payform. Expect `cancelled` (`payment_failed`) / `failed`.
5. **Abandon, resume live** — start checkout, close the tab, return to the register page within 10 min. Expect the **Continue Payment** card with every player and the same link, and a different cart blocked (`409`).
6. **Abandon, resume after expiry** — wait out the 10-min hold, reload. Expect the form back (rows swept to `cancelled`, `payment_expired`), and a fresh checkout issues a new link/timer.
7. **Webhook-before / after return** — to exercise the race, pay and immediately return: the success page must reconcile to `confirmed` even if the webhook is slow (or arrives first). Both orders must end `confirmed`/`paid` exactly once.

### Scenario coverage matrix

| Scenario | Covered by | Expected end state (registration / line) |
|---|---|---|
| Happy path | A (webhook+checkout), C-1 | `confirmed` / `paid` |
| Cart paid once | B-C1/C2, A (checkout), C-2 | all `confirmed` / all `paid` |
| Return-before-webhook reconcile | A (resolve), C-7 | `confirmed` / `paid` |
| Resume live, same cart | A (checkout) | unchanged `pending_payment` / `pending`, same link |
| Resume live, different cart or tier | A (checkout), C-5 | `409`, unchanged |
| Resume live, no stored link | A (checkout) | fresh attempt issued |
| Resume lapsed / `cancelled` | A (checkout), B-C4, C-6 | new `pending` attempt (re-priced) |
| Prior CHIP purchase cancelled on resume | A (checkout) | prior link unpayable; best-effort |
| Retry that drops a player | B-C7 | dropped player `cancelled` (`checkout_superseded`) |
| Decline → retry-success (same purchase) | B-S1, A (resolve), C-3 | `confirmed` / `paid` |
| Superseded attempt later paid | B-S2, B-C4 | `confirmed` / `paid` (points at paid line) |
| Cancel on CHIP | A (webhook), C-4 | `cancelled` (`payment_failed`) / `failed` |
| Network: CHIP-create fails | A (checkout → 503) | unchanged `pending` (no link); recover via resume |
| Network: webhook DB error | A (webhook → 500) | unchanged; CHIP retries |
| Network: reconcile throws | A (resolve → pending) | unchanged `pending_payment` |
| Expiry (no CHIP event) | B-S4, B-C6, A (resolve) | `cancelled` (`payment_expired`) / `pending` |
| Late paid rescues expired | B-S5, B-C6 | `confirmed` / `paid` |
| Idempotency: duplicate paid | B-S3a, B-C2, A (webhook) | `confirmed` / `paid` (single effect) |
| Idempotency: paid then late failed | B-S3c | `confirmed` / `paid` |
| Amount mismatch | B-S3b, B-C3, A (resolve) | `pending_payment` / `pending` + `amount_mismatch` |
| Capacity full (one player or cart) | A (checkout → 422), B-C5 | nothing created / unchanged |
| Concurrent double-submit (create) | A (checkout, `23505` retry) | one winner, reused |
| Refund of one player in a cart | B-C8, A (fire) | that line refunded; others `paid` |
| Bad webhook signature / no key | A (webhook → 401) | unchanged |

## Files

- `src/services/gateway/purchases.ts` — `createPurchase`, `getPurchase`, `cancelPurchase` and `refundPurchase`: what the app calls ([ADR 0048](../adr/0048-only-the-gateway-service-knows-chip.md)).
- `src/services/chip/chip.ts` — CHIP client (`createChipPurchase`, `getChipPurchase`, `cancelChipPurchase`), `chipOutcome`, expiry constants.
- `src/services/chip/interfaces/` — CHIP API payload types (`purchases-request.ts`, `purchases-response.ts`, shared `common.ts`).
- `src/app/api/v1/tournaments/[slug]/checkout/route.ts` — parses the cart, checks every player, reuses or refuses a live attempt, calls `start_checkout`, cancels superseded purchases. `_lib/items.ts` (request parsing), `_lib/eligibility.ts` (per-player checks), `_lib/purchase.ts` (CHIP purchase with one line per player, or the free settle).
- `src/services/checkout/settle.ts` — `settleCheckoutAttempt`, `findCheckoutAttempt`, `getCheckoutAttempt`. `follow-up.ts` — the emails a settle result calls for.
- `src/app/api/v1/webhooks/chip/route.ts` — signature verify + settle.
- `src/app/[locale]/tournaments/[slug]/register/(form)/page.tsx` + `_lib/cart.ts` + `_components/RegisterForm.tsx` — the cart: `FeeForm.tsx` has a row per player, and `DetailsForm.tsx` a section per player with details missing, saved together with one request per player; `_components/PaymentInProgress.tsx` — Continue Payment screen for a live attempt.
- `src/app/[locale]/tournaments/[slug]/register/_lib/resolvePaymentState.ts` + `paymentReturn.ts` — return-page reconcile + lazy expiry.
- `supabase/migrations/0154_checkout_attempts_table.sql` and `0158_payments_table.sql` — the tables. `0155_checkout_attempts_functions.sql` — `start_checkout`, `assert_participant_profile_complete`, `assert_payer_acts_for`, `assert_participant_not_self_managed_minor`. `0159_payments_functions.sql` — `compute_registration_amounts`, `count_taken_seats`, cart-aware `expire_stale_pending_payments`, `prune_audit_logs`. `0190_ledger_table.sql`, `0191_ledger_functions.sql` (`settle_checkout_attempt` and the other writers), `0192_ledger_triggers.sql`, `0193_ledger_rls.sql`, `0194_ledger_views.sql` (`tournament_payout_summary`) — the ledger. `0195_pending_gateway_fees_table.sql` and `0196_pending_gateway_fees_functions.sql` — CHIP's fees.
- `src/services/gateway-fees/` — `record.ts` (books one fee), `sweep.ts` (the daily job), `transfers.ts` (matches a payout to CHIP's transfer); `src/app/api/v1/cron/gateway-fees/route.ts`.
- `supabase/tests/settle_registration_payment.sql`, `checkout_attempts.sql`, `checkout_holds.sql`, `checkout.sql`, `payer_acts_for.sql`, `commission_math.sql`, `taken_seats.sql`, `expire_pending.sql`, `ledger.sql`, `gateway_fees.sql` — transaction-wrapped DB money-state regression tests, run in CI (see [Regression testing](#regression-testing) §B).
