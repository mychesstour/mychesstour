# Reschedule flow (moving a paid tournament to new dates)

Issue #592. Once a player has paid, the tournament's dates are locked ([tournament-editing.md](./tournament-editing.md)). An organizer who has to move the event asks for new dates. A platform admin reviews the request. If it is approved, the tournament moves and whoever paid chooses, for every player in their checkout, whether to keep the place or take a full refund. Apart from a cancellation, this is the only way a player gets a refund ([refund-flow.md](./refund-flow.md)).

Only the dates move. The venue country and state stay locked, because the country decides which payout rails the money moves on. A move to another hall in the same venue is an ordinary edit.

## Decisions

| Question                        | Answer                                                                                                                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No answer                       | Every place in the checkout is kept. |
| How long players have to choose | 3 days from approval, cut short at the new start (midnight at the venue) if that comes first.                                                                                                  |
| How far the tournament can move | The new start must be after today at the venue and no more than 6 calendar months after the original start (clamped to month end, e.g. 31 Aug + 6 months = 28 Feb). Earlier dates are allowed. |
| Changing one's mind             | Not possible. The choices for a checkout are sent once and are final, for the players who stay too (#1259), so a payment is refunded at most once for a date change. |
| Who chooses                     | The payer, for every player in the checkout, even one they no longer look after (#1259). They paid, and the refund goes back to them. A player, guardian or helper who didn't pay can't choose; they see that the payer decides, then what was chosen. |

## Flow

1. **Request.** `POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule` with `start_date`, `end_date` and `reason`. Owners and admins only. Refused when the tournament isn't published (409), has started (409), has no paid registration (409, edit it instead), has a cancellation under review (409), already has a pending reschedule (409), or **was already rescheduled once** (409, `rescheduleAlreadyUsed`). Also refused when the new dates are fewer days than the schedule needs (422, `rescheduleScheduleOutside`); approval checks it again (`schedule_outside_dates`). A tournament has at most one request that isn't rejected (`uq_tournament_reschedule_requests_not_rejected`, #1109), so it moves to new dates at most once; after a rejection the organizer may ask again. The manage page hides the request action once a reschedule was approved. Bad dates are a 422 that names the latest allowed start. The request stores the current dates alongside the new ones, `requested_by` and `requested_at`; its id is an integer.
2. **Review.** `/admin/reschedules` → `PATCH /api/v1/admin/tournament-reschedules/[id]` (`[id]` is the request's integer id; `approve`, or `reject` with a `review_note`, stored with `reviewed_by` / `reviewed_at`; the table's CHECKs keep a pending request unreviewed, a rejection noted, and a choice deadline on approved requests only). Both outcomes email the organization's owners and admins plus its contact address.
   - Filing emails everyone with `platform.tournament_reschedule.review`, and the daily `/cron/tournament-requests` reminds them 3 days and 1 day before the start while the request waits (#1186). Registration stays open: a player who pays now gets the same choice if the dates change.
   - A request still pending when the tournament starts can't be approved. The same job rejects it with a standard note and no `reviewed_by`, and emails the organization. The dates stay, and the payout is no longer held.
3. **Approve (one DB transaction).** `review_tournament_reschedule()` locks the tournament and checks again that it is published, hasn't started, still has the dates the request was made against, and that the new start is still in the future and within 6 months. It refuses while an organizer payout is in flight (`RESCHEDULE_BLOCKED_BY_PAYOUT`). It then:
   - moves `start_date` / `end_date` (the schedule, if there is one, moves with the start: a trigger from #524 shifts every item by the same number of days);
   - shifts the registration deadline, `registration_closed_at` and every entry fee's `early_bird_until` and `late_from` (`tournament_entry_fees`) by the same number of days (the deadline never moves before `published_at`; the late price keeps its distance from it, at most 72 hours, so one that had started starts again before the new deadline);
   - sets `choice_deadline`;
   - inserts one `tournament_reschedule_responses` row (choice NULL) per **confirmed** registration with a paid registration payment.
     The paid-fields guard lets those columns change only while `app.reschedule_tournament_id` names this tournament, which the function sets for that one UPDATE.
4. **Notify.** After the response, each address (participant, guardian, payer) gets one "tournament rescheduled" email with both date ranges, the reason and the deadline, however many of the tournament's players it covers (#1250). It names only the players that address was always told about, each with their own option. The payer's says that they choose once for all their players and that it's final, with a "Choose Now" button; if they paid in several checkouts, that each has its own choice. Everyone else's says that the payer decides, without the button. A free or charged-back entry has no refund to choose, so its email only says the dates moved, and the organizer's and admin's counts leave it out while it has no answer (`src/services/reschedules/refund-option.ts`). A player who was mid-checkout at the approval gets the choice, and this email, when the payment settles before the deadline (`notifyLateRescheduleChoices`). The listing and the tournament page are revalidated.
5. **Choose.** `/my` shows the payer one form per checkout, above their registrations. `list_my_reschedule_choices()` lists the checkouts still waiting for them, with every player paid for. Nothing is selected in advance, every player needs an answer, and a last step names who stays, who is refunded and the total. `POST /api/v1/me/checkouts/[id]/reschedule-choices` → `choose_reschedule_options(checkout_attempt_id, payer_user_id, choices)` (`0177_tournament_reschedule_responses_functions.sql`) saves all the answers together, or none: it refuses anyone but the payer, a player missing or from another checkout, and a checkout that has already answered. `responded_by` and `responded_at` record the payer and the time on each response.
   - `keep` leaves the registration confirmed.
   - `refund` inserts a `refunds` row pinned to the registration's paid line (`reason = 'tournament_rescheduled'`, what is left of the line, like a cancellation refund), points the response's `refund_id` at it, and sets the registration to **`withdrawn`**, which frees the seat.
   - The whole form is refused after the deadline, once answered, and once the tournament is cancelled.
   - **A free entry has no choice.** There is nothing to refund. The form lists it with the reason, its place is kept, and its response stays unanswered. A checkout with only free entries has no form.
   - **Neither does a charged-back entry.** The payer's bank already returned the money. If the dispute is won before the deadline and the checkout hasn't answered, the form offers the choice again.
6. **Fire.** The refund sweep fires the refund. The players of a checkout who are refunded share one CHIP refund (#1258). `list_unfired_cancellation_refunds` lists refunds on cancelled tournaments **or** with `reason = 'tournament_rescheduled'`. Settlement, outcome emails and the stuck-refund tools are the cancellation flow's ([refund-flow.md](./refund-flow.md)).

## Guards

- **`withdrawn` is final.** The `guard_withdrawn_registration` trigger refuses any change to a withdrawn registration's status or `current_payment_id`. Checkout resumes a failed or cancelled registration row by pointing it at a new payment. Doing that to a withdrawn row would hang its refund on the new payment, and the sweep (which joins `current_payment_id`) would refund the new purchase. The checkout route already refuses a withdrawn registration; the register page explains why.
- **Payouts wait.** `tournament_payout_block_reason` returns `reschedule_pending` while a request is pending or while an approved request's choice window is open, so the organizer isn't paid out money a player may still take back.

## Known limits

- The organizer's refund list names a withdrawn player "Player", because names come from the roster, which leaves withdrawn registrations out.
- Organizer Agreement §7/§10 and Terms §4 still describe refunds as cancellation-only. The legal text needs rewording separately.

## Files

- `supabase/migrations/0143_tournament_reschedule_requests_table.sql`, `0176_tournament_reschedule_responses_table.sql` and `0149_registrations_table.sql` (the `withdrawn` status), `0191_ledger_functions.sql` (`review_tournament_reschedule`, which refuses once a payout entry is on the ledger or a payout is processing), `0177_tournament_reschedule_responses_functions.sql` (`choose_reschedule_options`, `list_my_reschedule_choices`)
- `supabase/tests/tournament_reschedule.sql`, `supabase/tests/reschedule_responses.sql` (responses, choices, refusals, RLS), `supabase/tests/reschedule_choices_race.sql` (the form sent twice at once)
- `src/lib/tournaments/reschedule.ts` (date rules shared by the route and the form)
- `src/app/api/v1/organizations/[orgId]/tournaments/[id]/reschedule/route.ts`, `src/app/api/v1/admin/tournament-reschedules/[id]/route.ts`, `src/app/api/v1/me/checkouts/[id]/reschedule-choices/route.ts`
- `src/services/reschedules/` (notifications, the manage-page summary, the `/my` lookups)
- `src/app/admin/reschedules/`, `RescheduleTournament.tsx` (manage page), `RescheduleForm.tsx` and `RescheduleLines.tsx` (`/my`)
- Email templates `tournament-rescheduled`, `tournament-reschedule-approved`, `tournament-reschedule-rejected`
