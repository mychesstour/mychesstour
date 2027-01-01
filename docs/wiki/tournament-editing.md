# Tournament editing (what can change, and when)

Which tournament fields an organizer can still change at each point in a tournament's life (issue #536). The rule is written once, in `src/lib/tournaments/edit-policy.ts` (`LOCKS_AT`); everything else follows that module, so change the policy there and nowhere else.

## Stages

A tournament moves through these stages, in this order. A field locked at one stage stays locked at every later one.

| Stage | When | What it means for editing |
|---|---|---|
| `draft` | `status = 'draft'` | Everything is editable. Fields not filled in yet (dates, deadline, venue) are NULL, and a draft with no dates doesn't count as "past". The database requires them once the tournament leaves draft (#988). |
| `published` | published, start date not reached, no paid registration | Everything but the commission rate is editable, but the tournament has to **stay publishable** (see below). |
| `paid` | published, start date not reached, at least one paid checkout attempt | What the player paid for is locked. Capacity can only go up. |
| `ongoing` | the venue's today is between the start and end dates | Nothing is editable. |
| `completed` | the venue's today is after the end date | Nothing is editable. |
| `cancelled` | `status = 'cancelled'` | Nothing is editable. |

"Today" is always today **at the venue** (`getTodayInTimeZone(tournament.timezone)`), never the server's or the reader's. A tournament can reach `ongoing` without ever being `paid` (a free event, or nobody registered). Because the stages are ordered, it's still treated as past `paid`.

## Field matrix

✓ = editable, ↑ = may only increase, "later only" = may only move later, ✗ = locked.

| Field | draft | published | paid | ongoing | completed / cancelled |
|---|---|---|---|---|---|
| `description` | ✓ | ✓ | ✓ | ✗ | ✗ |
| `name` | ✓ | ✓ | ✓ | ✗ | ✗ |
| `venue_name`, `venue_city` | ✓ | ✓ | ✓ | ✗ | ✗ |
| `registration_deadline` | ✓ | later only | later only | ✗ | ✗ |
| schedule (`tournament_schedules`, #524) | ✓ | ✓ | ✓ | ✗ | ✗ |
| `venue_country`, `venue_state` (and the derived `timezone`) | ✓ | ✓ | ✗ | ✗ | ✗ |
| `start_date`, `end_date` | ✓ | ✓ | ✗ | ✗ | ✗ |
| `format` (`format`), `time_control` (`time_control_category`, `base_minutes`, `increment_seconds`, `delay_seconds`) | ✓ | ✓ | ✗ | ✗ | ✗ |
| `is_fide_rated`, `is_national_rated` | ✓ | ✓ | ✗ | ✗ | ✗ |
| restrictions (`max_rating`, `min_age`, `max_age`, `age_cutoff`, `nationality`, `gender`) | ✓ | ✓ | ✗ | ✗ | ✗ |
| `rounds` | ✓ | ✓ | ✓ | ✗ | ✗ |
| `max_participants` (capacity) | ✓ | ✓ | ↑ | ✗ | ✗ |
| entry fees (`tournament_entry_fees`, #1104; the database freezes them at the first registration, paid or not) | ✓ | ✓ | ✗ | ✗ | ✗ |
| `prizes` | ✓ | ✓ | ↑ | ✗ | ✗ |
| commission terms (`tournament_details.commission_rate`, `commission_min_cents`; not organizer-editable through the API at all; NULL on a draft, fixed at publish) | ✓ | ✗ | ✗ | ✗ | ✗ |
| payout beneficiary (nomination, `tournament_details`) | ✓ | ✓ | ✗ | ✗ | ✗ |

### Why

- **At the first payment**, the fields that define what the player bought into lock: the price, who receives the money, when and where it runs, what kind of event it is, and who may enter. Changing any of them rewrites a transaction that has already happened. Tightening eligibility could disqualify someone who already paid. Moving the dates could make the event impossible for them to attend. The venue country decides which payout rails the money moves on. **A tournament that has to move after taking payment goes through a reschedule request** (see [reschedule-flow.md](./reschedule-flow.md)), not an edit: an admin approves the new dates and each paid player can keep their place or take a full refund.
- **Capacity can still go up after the first payment, but not down.** More places harms nobody who has paid, and lets an organizer whose event sells out open more. Fewer places could leave a paid player without a seat. Once the tournament starts, registration has closed, so capacity locks with everything else. The rule lives in `INCREASE_ONLY_FROM` in the policy module; `isChangeAllowed` combines it with the locks.
- **Prizes can only be added to after the first payment.** Players entered for the prizes they saw, and better ones harm nobody. Allowed: more placements or categories, more cash, more items (trophy, medal, certificate, other). Every prize already there keeps its category and placement, at least its cash, its items, and its description (which can be extended). `prizesOnlyImproved` (`src/lib/tournaments/prizes.ts`) checks it for the route, and `replace_tournament_prizes` for any writer (`PRIZES_REDUCED`, a 409).
- **The registration deadline only moves later once published**, paid or not: players plan around the date they were shown. An organizer who wants to stop entries sooner closes registration instead. `guard_tournament_deadline_later` refuses an earlier one for any writer (`REGISTRATION_DEADLINE_EARLIER`), except an approved reschedule. A start date can therefore only move earlier while the deadline still fits before it. The wizard leaves an unchanged deadline out of the save.
- **Capacity is optional: an empty `max_participants` means no limit**, on a draft and once published. No limit counts as the highest capacity, so after the first payment a limit can be removed, but not set where there was none. The wizard says so under the field, and locks it in that case.
- **Capacity never goes below the seats already taken**, at any stage (#591). Settlement doesn't re-check capacity, because a player mid-checkout was promised the seat when the hold was taken. So before this, an organizer could lower capacity under live holds and all of them would still confirm: five players against a capacity of three. The floor is confirmed registrations plus live holds. It matters before the first payment; after it, increase-only already covers it.
- **The number of rounds stays editable until the start**: organizers set it to the turnout, which they know only once players have paid. The API takes it as `rounds`, beside `format`.
- **The schedule stays editable until the start**, after a payment too. The dates are what a player paid for and they lock; the times inside those days are logistics, like the hall. Items can't overlap (#1225): one may start the moment another ends, but not before, whatever order they were entered in (`scheduleOverlaps` in the app, `SCHEDULE_INVALID: overlap` from `replace_tournament_schedule`). They must fall within the dates (`replace_tournament_schedule` refuses anything else, and a published tournament can't be shortened past an item: `trg_tournament_schedules_dates`, checked when a draft is published too; a reschedule to dates the schedule doesn't fit is refused), and they move with the start date when it changes, keeping their wall-clock times, so an approved reschedule carries the schedule along.
- **Cosmetic fields stay editable until the start**: correcting a typo in the name, or moving to another hall at the same venue, doesn't change what anyone paid for.
- **Once started**, nothing is editable, the same as once ended or cancelled.
- **Ended and cancelled** tournaments are records.

Only the commission rate locks *at* publish: publishing fixes it to the rate in effect at that moment, and it never changes after that, whether or not anyone has registered ([payment-flow.md](./payment-flow.md#commission-schedule), #856). Otherwise, what publishing adds is the publishable bar below.

## Schedule times are wall-clock times

`tournament_schedules.starts_at` / `ends_at` are `timestamp` without a time zone (#1105): "9:00 on 6 March" at the venue, whatever the venue's zone. The editor sends them as `YYYY-MM-DDTHH:MM:SS` (`toScheduleItems`) and reads them back the same way (`toScheduleRows`); the tournament page prints them as written (`ScheduleList`, through `wallClock` in `src/lib/tournaments/schedule.ts`), with the venue's zone named under the list. Nothing converts them between zones on the way in or out, so correcting a tournament's `timezone` leaves the agenda alone, and the checks against the tournament's dates (`scheduleItemProblem`, `replace_tournament_schedule`) compare wall clocks. An offset in a string a client sends is ignored, by the app and by the database.

When an instant is needed, the tournament's timezone makes it: `tournament_end_instant` reads the last item `AT TIME ZONE tournaments.timezone`, and anything that compares an item with `now()` (a reminder, for instance) does the same, in SQL or in the app with the tournament's `timezone`.

## Format, time control and restrictions

These are plain columns on `tournaments` (#1102), and each is checked in the wizard, the create and edit routes and the database alike.

- **The time control must fit its category**, on FIDE's time for 60 moves: base minutes plus increment seconds. Blitz is 10 or less, rapid over 10 and under 60, classical 60 or more (`timeControlFitsCategory` in `src/lib/tournaments/format.ts`, `chk_tournaments_time_control_category`). A draft with no base time yet passes. An edit that changes only the category is checked against the saved time control.
- **Restrictions** are `max_rating`, `min_age`, `max_age` (exclusive: 18 means under 18), `nationality` (an ISO alpha-2 code) and `gender`. The wizard and the API still exchange them as a list of items; `restrictionColumnsFromInput` and `restrictionItemsOf` in `src/lib/tournaments/restrictions.ts` convert between the two. There is no minimum rating. In the wizard each end of an age range is its own row, Min Age and Max Age (#1277), and the numbers must be whole and above 0: a row whose text isn't a number would otherwise be saved as no limit.
- **Ages are judged by `age_cutoff`**, which the organizer picks in the wizard: `january_1` (the default), `birthday` (the start date) or `december_31`. The date is worked out from the start date when it is needed (`ageCountingOf` in `src/lib/tournaments/age-cutoff.ts`, `meets_age_rule` in the database), so moving the start date moves it too. On `january_1` a player who reaches the maximum age that very day still counts as under it, as FIDE has it. The choice locks with the restrictions.
- **The venue city** (`venue_city`, at most 100 characters) replaces the free-text address; publishing needs it.

## Entry fees

A tournament's fees are rows of `tournament_entry_fees` (#1104), one per fee: the standard fee anyone eligible pays, plus fees for titled players, a rating band, an age band, a nationality or OKU players (an approved OKU card). A fee has one kind of condition; kinds aren't combined. There is no unrated fee: the standard fee is what a player who qualifies for nothing else pays, so an organizer who charges unrated players most sets that as the standard fee and adds a cheaper rating-based one. The create and edit routes take them as an array (`entry_fees`), check it with `entryFeesFromInput` in `src/lib/tournaments/entry-fees.ts`, and save the whole set with `replace_tournament_entry_fees`, the table's only writer. It numbers the fees 1, 2, 3, … in the order sent.

- **A paid fee is at least RM5**, and so is an early-bird price. A free fee has no early bird or late fee. The wizard checks both (`validateFees`), and the database has the same CHECKs.
- **Every fee has up to three prices: early bird, normal and late.** The organizer sets normal prices, and the early bird and late fee as amounts off or added. They are set on the standard fee and apply to every other paid fee; one checkbox (`sameOffsets` in the wizard's state) turns that off, and each fee then has its own amounts. The dates are the tournament's either way. The row stores `early_bird_discount_cents` and `late_fee_cents`, so nothing says which mode was used: the form shows the checkbox on when every paid fee has the standard fee's amounts.
- **The dates come from the wizard's form.** The organizer sets the date and time the early bird ends and the late fee starts, in the venue's time. The form keeps the late fee's start as its distance from the registration deadline (48 hours to begin with), so it moves with the deadline, as it does in the database (`shift_tournament_late_fees`), also after the fees are locked. **Once a published tournament's late price has started, it stays on** when the deadline moves: players have paid it, and moving it would let later ones pay less. The form then keeps its start (`startedAt`) and doesn't let the organizer change it.
- **An organizer can add several fees of one kind** (U12 and U18), except OKU. The age fee reads "from X to Y years old", stored as `min_age` X and `max_age` Y + 1 (exclusive, like the restriction). A fee whose periods end on other dates than the standard fee's, which only the API can make, is carried through a save unchanged.
- **Periods fit the tournament** (#1105, `trg_tournament_entry_fees_periods`, checked at commit): an early bird ends by the registration deadline, and a late fee starts 24 to 72 hours before that deadline. A late price that had started before the deadline moved may be further from it. The wizard refuses an early bird that ends after the deadline (`earlyBirdAfterDeadline`) and a late fee outside that window (`lateStartWindow`). Moving the deadline to before the early bird ends, or so the late fee would start before then, is refused too; the routes answer either case with a 422 (`entryFeePeriods`).
- **An age-based fee needs `age_cutoff`**; the routes set the organizer's choice, or `january_1` without one.
- **An edit that changes the fees, schedule or prizes is saved in one step** by `update_tournament`, which updates the tournament's columns and calls `replace_tournament_entry_fees`, `replace_tournament_schedule` and `replace_tournament_prizes` in one transaction: either everything is saved or nothing is, and the rules comparing them with the tournament see only the end result. Other edits are a plain update. The route compares the set regardless of order, and compares instants as instants. Once the tournament has a registration the function refuses any change (`ENTRY_FEES_FROZEN`, a 409 naming `entry_fees`). The edit policy still locks fees at the first payment, so a change in between is refused by the database rather than by the wizard.
- **Creating a draft with fees is two writes**: the tournament insert, then the function. If the function refuses the fees, the route deletes the new draft.
- **Readers get the rows as they are.** `GET /tournaments` and `GET /tournaments/[slug]` return `entry_fees` as fee rows (`ENTRY_FEE_COLUMNS`), and the detail also returns `age_cutoff`. `entryFeePrice` and `entryFeePeriod` price a fee at an instant the way `start_checkout` does (early bird, regular or late), so the price shown is the price charged. The tournament page and the register form list every fee with its conditions and its early-bird or late price; the form selects by fee id, so two fees of one tier stay apart.
- **Age is judged by `age_cutoff`** in the register form and the checkout route too (`checkAgeEligibility`): whole years on the date it gives, `min_age` inclusive and `max_age` exclusive, as in the database.

The public archive (#620, `search_archived_tournaments`) filters on `time_control_category`: rapid, blitz or classical.

## Published tournaments stay publishable

A published tournament (`status = 'published'`) is checked after every edit against the same validator the publish route uses (`validatePublishable`, `src/lib/tournaments/publish-validation.ts`). An edit that blanks a required field or moves a date into the past is refused with a **422** listing what it broke.

- Only problems **the edit introduces** are reported. A listing published before a rule existed can still have its description fixed without first being brought up to date.
- **Registration closes at least 1 hour before the first schedule item**, so it can stay open into the morning of the first day (`trg_tournaments_deadline_before_schedule`, checked at commit, whichever of the two moves). The routes answer with a **422**. A draft isn't checked until it is published. Both are saved in one step, so moving them together works.
- The schedule can't be emptied, and its items must stay inside the dates (**422**).
- Renaming it to a name another published tournament has, past ones included, is refused with a **409** `NAME_TAKEN` (`uq_tournaments_name_published`). Publishing a draft under such a name is refused the same way.
- Prizes and a player limit are optional.
- The "must be in the future" checks only apply to a date **the edit changes**. A deadline that has already passed is a closed registration, and resending it unchanged is not an error.

## Enforcement

| Layer | Where | Covers |
|---|---|---|
| Database (authority for the `paid` stage) | `guard_tournament_paid_fields` trigger, `supabase/migrations/0118_tournaments_functions.sql` | Every `paid`-locked column, and a capacity decrease, for any writer (service role, SQL editor). Raises `P0001` naming the columns. Prizes are checked by `replace_tournament_prizes`. |
| Database, deadline | `guard_tournament_deadline_later` trigger, `0118_tournaments_functions.sql` | A published tournament's deadline moving earlier, for any writer. |
| Database, capacity floor (every stage) | `guard_tournament_seats_taken` trigger, same file | A capacity below the seats already taken: confirmed registrations plus checkout holds still inside the 10-minute window (`count_taken_seats`, the count `assert_tournament_capacity` uses). Raises `P0001` with a `CAPACITY_BELOW_TAKEN: <n>` sentinel. |
| API (readable errors, the date stages) | `PATCH /api/v1/organizations/[orgId]/tournaments/[id]` | Every stage. **409** `CONFLICT`, with `message` saying why and `details` listing the refused field names. **422** for the publishable bar, and for a capacity below the seats taken ("5 places are already taken, so capacity can't go below 5."), mapped from the trigger's error rather than checked first. |
| API, payout beneficiary | `PUT .../tournaments/[id]/beneficiary` (nominate, withdraw) and `POST`/`DELETE .../nominations/[tournamentId]` (accept, decline), via `beneficiaryLockResponse` in `src/app/api/v1/organizations/_lib/beneficiary-lock.ts` | The date stages: from the start date, all four are refused with a **409** and `lockReason(stage)`. `guard_tournament_beneficiary_columns` covers `paid` for all four, and the RPCs refuse a cancelled tournament. The nominee's pending list (`GET .../nominations`) leaves out the ones the dates have locked. |
| Edit wizard (no surprises) | `src/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/` | Takes `paid` from the manage-data loader's `hasPaidRegistration`, which uses the same helper as the PATCH route (`hasPaidRegistration` in `src/services/payments/paid-registration.ts`), so the two can't disagree. Disables locked fields, explains why in a banner, and leaves locked fields out of the PATCH body. After a payment the capacity input won't go below the saved capacity (`savedCapacity`, passed from the server, never from sessionStorage). The capacity input doesn't know the seats taken (holds change by the minute, so a number from page load would be stale); a decrease below them comes back as the route's 422 message. The edit page redirects to the manage page once nothing is editable, and the manage page only offers "Edit Tournament" while something is. Cancel leaves without saving and clears the wizard's sessionStorage, so the next visit starts from what's saved rather than restoring abandoned edits. |

The date-based stages (`ongoing`, `completed`) are deliberately **not** in the database: they depend on today at the venue, and a second definition of that in SQL would drift from `getTodayInTimeZone()`.

### "Changed", not "present"

Both the trigger and the route refuse a locked field only when its value **changes** (for capacity after payment, only when it goes down). A client that resends a locked field at its current value is fine. The route compares jsonb fields structurally (key order ignored, like `IS DISTINCT FROM` on jsonb) and the registration deadline as an instant, so `…Z` and `…+00:00` for the same moment are equal. The wizard avoids the question by not sending locked fields at all.

## Known limits / follow-ups

- **Rescheduling a paid tournament** isn't possible by editing; it goes through the reschedule flow (#592, [reschedule-flow.md](./reschedule-flow.md)). The paid-fields guard lets the dates, deadline and fee validity change only inside `review_tournament_reschedule()`.
- **Raising capacity doesn't promote anyone.** There's no registration waiting list today, so more places simply means the checkout stops reporting "full" (#590).
