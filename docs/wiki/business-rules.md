# Business rules

Every business rule on the platform, in plain words. Use it to answer "is this allowed?" and to check a change against what was decided. Each section links to the page that explains how the rule is enforced.

- A rule with no marker is enforced today.
- **Planned (#issue)** means it's decided but not built. Nothing enforces it yet.
- [Open questions](#open-questions) lists the rules that conflict or aren't settled.

When a rule changes, change this page in the same pull request.

## Contents

1. [Accounts](#accounts)
2. [Identity](#identity)
3. [Guardians and helpers](#guardians-and-helpers)
4. [OKU and health consent](#oku-and-health-consent)
5. [Ratings and titles](#ratings-and-titles)
6. [Organizations and staff](#organizations-and-staff)
7. [Commission](#commission)
8. [Tournaments](#tournaments)
9. [Entry fees](#entry-fees)
10. [Registration and payment](#registration-and-payment)
11. [Cancellation, refunds and new dates](#cancellation-refunds-and-new-dates)
12. [Payouts](#payouts)
13. [Prizes and winners](#prizes-and-winners)
14. [Personal data](#personal-data)
15. [Deletion and records](#deletion-and-records)
16. [Open questions](#open-questions)

## Accounts

See [authentication-flow.md](./authentication-flow.md).

- An account holder must be 18 or over and must give a date of birth. Someone under 18 takes part only as the dependent of a parent or legal guardian.
- One account per mailbox. Capitals don't make a new address, and neither do `+tags` or Gmail dots.
- The Terms must be accepted at signup. Every acceptance is kept, with its version.
- 5 failed logins lock that email address for 15 minutes. A wrong current password in Settings counts as one.
- A user can change their password in Settings by giving the current one (#1319). They stay signed in there, every other device is signed out within an hour, and they get an email.

## Identity

- One person has one player record, checked by MyKad, MyKid or passport number. A number already in use is refused, without saying whose it is.
- A name is saved with normal capitals, at signup and when adding a dependent: `magnus CARLSEN` becomes `Magnus Carlsen`. Capitals typed on purpose, as in `McDonald`, are kept (#1313).
- The document, a gender and a nationality are required when adding a dependent. An account holder can add theirs in Settings, or when they first register.
- It can be set once. Support corrects a mistake.
- The full number is never stored: we keep a scrambled form and the last 4 characters. No copy of the document is asked for.
- The first 6 digits of a MyKad or MyKid must match the date of birth.
- Passports from any country are accepted, and need the player's nationality: two countries can issue the same number. Another country's national ID isn't accepted.
- The same person can still be added twice with two different documents, such as a MyKad and a passport.

## Guardians and helpers

A **guardian** acts for someone under 18. A **helper** acts for an adult. Either can register and pay for the player.

**Limits**

- A dependent record has one active guardian or helper at a time.
- One person can act for at most 10 players.
- Someone who has a helper can't act for others, and someone who acts for others can't have a helper.

**Guardians**

- Only a parent or legal guardian can act for someone under 18, and they accept the Terms for them.
- The same dependent (name and date of birth) can't be added twice to one account.
- Only an adult dependent can have a contact email.
- A dependent with a payment in progress can't be removed.
- An account can't be deleted while it acts for a dependent. The guardian hands them over or removes them first.

**Helpers**

- Only an adult who manages their own account can invite a helper, and they can't invite themselves.
- A helper must be 18 or over with their own account, and can't be named as a "legal guardian".
- A player has one helper at a time. Accepting an invitation cancels the player's other pending ones.

**Links**

- A helper invitation or an account handover expires after 72 hours, and works only for the address it was sent to.

**Turning 18**

- The guardian is told 30 days before the dependent's 18th birthday.
- From the birthday, the guardian can't register them for new tournaments.
- The guardianship ends 30 days after the birthday. A handover that is still open is allowed to finish first.
- A handover gives the dependent their own account and keeps their history.
- An adult whose old profile has no guardian and no account can claim it from a new account, with the name and identity document on it (#1038). The answer is the same whether or not a profile matches, and an admin decides. The admins are emailed about each new claim, and the player sees when they last asked, matching or not (#1263). The home page and Settings offer it until the player has saved an identity document. On the home page the player can dismiss it, and sending a request hides it in that browser.
- An approved claim keeps the old profile and its id. Everything the newer profile holds moves onto it, and the newer one is deleted. It isn't possible when both have an entry in the same tournament.

## OKU and health consent

- Explicit consent to use health data is needed before an OKU card can be uploaded. Withdrawing it deletes the card.
- An admin approves or rejects the card, and a rejection needs a note. A new upload goes back to pending.
- An approved card gives the OKU entry fee and lets the player win OKU prizes.
- A player's age is public. Their OKU status isn't: approved OKU status is health data, so only the player, whoever acts for them, platform admins and the organizers of tournaments they enter see it.
- The winner of an OKU prize is named publicly, like any other winner. The consent given when the card is uploaded says so. If it's withdrawn, or was given before it said so, the name is hidden on that prize until the player agrees again.
- The date of birth and the card are private, except that an organizer sees the date of birth of players registered for their tournament.

## Ratings and titles

See [ADR 0028](../adr/0028-a-fide-id-must-carry-the-players-name.md), [ADR 0040](../adr/0040-mcf-ratings-are-imported-from-its-published-list.md), [ADR 0041](../adr/0041-an-mcf-id-can-be-used-before-it-is-listed.md), [ADR 0043](../adr/0043-a-fide-id-can-be-used-before-it-is-listed.md) and [ADR 0045](../adr/0045-one-national-rating-id-per-country.md).

- A player can have one national rating ID per country (#1247).
- A confirmed FIDE ID or national rating ID belongs to one player only.
- The name on the FIDE profile must match the player's name. So must the name on a national federation's rating list, except that words such as bin, binti, a/l and a/p don't count.
- FIDE ratings and titles come from FIDE and refresh every month. Nobody can type them in.
- National ratings come from the federation's published rating list, imported once a month. Nobody can type them in. Only Malaysia's (MCF) is imported so far, so an ID from any other country stays unconfirmed and has no rating.
- A FIDE ID that FIDE doesn't list yet (#1193), or a national rating ID that isn't on its federation's list yet (#1192), can be saved as unconfirmed, once the player has checked the number. Nobody else is stopped from adding the same number.
- The monthly FIDE refresh and national rating import confirm it when it's listed under the player's name. If two players have the same number and a matching name, the one added first gets it.
- An unconfirmed ID can be corrected or removed, and stays until then. A confirmed one can't be changed.
- Organizers see which of their participants have an unconfirmed ID. The starting rank shows it too, as Unrated (#1310), but the public profile leaves it out. It never carries a rating or title.
- In the starting rank, a player with an ID but no rating is "Unrated". The ID and rating are blank only for a player with no ID.

**MCT ID (#1260)**

- Every player with a nationality has a MY Chess Tour ID, such as `MY10000001`: the country code of their nationality and a number. They get it when their nationality is first saved. Dependents get one too.
- Each country has its own count, so always show and compare the whole ID.
- It never changes, even when the nationality is corrected, and is never given to another player.
- It's used in the participant export for a player with no national rating ID, because Swiss-Manager skips players without one. If two players in a file have the same unconfirmed national rating ID, each gets their MCT ID.
- It's ours, not a federation's. Organizers should know that before they send results to MCF.
- A player who adds a national rating ID later has a different ID in the next export, so organizers should do their final export after registration closes.

## Organizations and staff

See [roles-and-permissions.md](./roles-and-permissions.md) for the full list of who can do what.

**Applying**

- One person can apply for as many organizations as they like, with at most 5 submissions a day.
- An organization has at most one pending or approved application. Once approved, it can't apply again.
- An application needs an entity type, the legal registered name, acceptance of the Organizer Agreement, and 1 to 10 documents. The form names the document it expects for the entity type, and others that help. The reviewer sees the same list. Only the number of documents is checked.
- A registration number is required, except for an independent organizer or an institution.
- A company gives its new 12-digit SSM number. The old format (`1234567-X`) is refused, so one company can't appear under two numbers.
- An admin approves or rejects the application, and a rejection needs a note. A rejected application can be corrected and sent again. The admins are emailed each time one is sent (#1318).
- Approved organizations can't share a name. Pending ones can.
- Approved organizations can't share a registration number, unless they are different entity types. Spaces, dashes and case don't count. Pending ones can share one, and whichever is approved first gets it. Deleting an organization frees its number.
- The admin sees a warning on an application whose number another approved or pending organization has, with a link to it. The applicant isn't told, since that would reveal another organization's number.
- An organization's web address is set at approval and is never given to another organization.

**Staff**

- An organization has exactly one owner, the person who applied. **Planned (#959):** transferring ownership.
- Only the owner can:
  - change the organization's profile, accept the agreement, and see its documents, bank account and audit log
  - replace the bank account
  - change staff roles and remove staff
  - request a cancellation or an early payout
  - nominate a payout beneficiary, or answer a nomination
- An organization admin can invite staff, run tournaments, ask for new dates, enter winners, and see registrations and money. For how long they see players' data, see [Personal data](#personal-data).
- A staff invitation expires after 30 days and works only for the address it was sent to. It can't offer the owner role.

**Bank account**

- An organization has one active bank account, and two organizations can't use the same one.
- The bank's account holder name must match the registered name. If it doesn't, an admin decides, with a note.
- Replacing the account means verifying the new one before any payout.

## Commission

See [payment-flow.md](./payment-flow.md).

- The commission comes out of the organizer's share. A player pays the entry fee and nothing more.
- It is a percentage of the entry fee or a minimum per paid entry, whichever is higher:

| Plan        | Rate | Minimum | Who                                                    |
| ----------- | ---- | ------- | ------------------------------------------------------ |
| Standard    | 7%   | RM2     | Every organization                                     |
| Sports body | 5%   | RM2     | National and state sports bodies an admin has verified |

- A free entry pays no commission.
- A plan's minimum can't be more than the lowest a paid entry can cost (see [Entry fees](#entry-fees)). If that amount changes, the limit changes with it.
- A tournament's rate is fixed when it is published, and never changes after that.
- An increase needs at least 90 days' notice. A reduction can start any time.
- A plan has one pending change at a time. It can be cancelled until it takes effect.
- **Launch promotion:** standard drops to 5%, then goes back to 7%. A tournament published before it ends keeps 5%. An admin has to schedule both changes at launch; nothing sets them up automatically.

## Tournaments

See [tournament-editing.md](./tournament-editing.md).

**Publishing**

- The organization must be approved and on a pricing plan.
- The tournament needs:
  - a name that no other published tournament has, past ones included. Capital letters don't make it different. Drafts and cancelled tournaments don't count
  - a venue name, city and state
  - a start date, an end date and a registration deadline
  - a format, the number of rounds and a time control
  - a normal price for the standard entry fee
  - a schedule with at least one item
- A published tournament keeps meeting these: it can't be renamed to a taken name, left without a schedule, or left with schedule items outside its dates.
- Prizes are optional.
- A maximum number of players is optional, and is at least 2. Without one there is no limit.
- The start date and the deadline must be in the future. The end date can't be before the start date.
- Registration closes at least 1 hour before the first item on the schedule, so it can stay open into the morning of the first day.
- The time control must fit FIDE's category. Base minutes plus increment seconds: up to 10 is blitz, over 10 and under 60 is rapid, 60 or more is classical.
- A published tournament can't go back to being a draft.
- Dates are always read in the venue's time zone.

**Who can enter**

- An organizer can limit a tournament by maximum rating, minimum age, maximum age, gender and nationality. There is no minimum rating.
- A minimum age includes that age, and a maximum age doesn't: "under 12" means 11 or younger.
- The organizer picks the date ages are counted on: 1 January of the tournament's year (the default), the start date (the player's birthday), or 31 December.
- For 1 January, a player who turns the maximum age on that day still counts as under it.
- An unrated player can enter a tournament that has a maximum rating.
- Every player needs a date of birth, gender, nationality and a MyKad, MyKid or passport number before they can be registered for any tournament, paid or free. It's the player's own details that count, not those of the guardian or helper registering them.
- A FIDE-rated tournament needs a FIDE ID. An unconfirmed one is enough, and the player counts as unrated.
- A national-rated tournament doesn't need a national rating ID (#1257). The register form offers the field, for the venue's country; another country's ID or rating doesn't count. A player without an ID isn't eligible for national rating calculation, so the tournament doesn't count towards their national rating. That isn't the same as unrated, which means having an ID but no rating yet. A player with an unconfirmed ID counts as unrated.
- Where rating limits and rating fees use the national rating, a player without an ID is treated like any player with no rating: they can enter a tournament that has a maximum rating, but can't take a fee that has a minimum.

**Editing**

| When                        | What can change                                                                                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Published, nobody has paid  | Everything except the commission. The registration deadline can only move later                                                                                             |
| After the first payment     | Name, description, venue name and city, rounds and schedule. The registration deadline can only move later, and the maximum number of players and the prizes can only go up |
| Started, ended or cancelled | Nothing                                                                                                                                                                     |

- Entry fees lock earlier: at the first registration, even a free one.
- The maximum number of players can't go below the seats already taken. After the first payment it can be raised or removed, not lowered. A tournament without a maximum can't be given one after that, so removing it is final.
- After the first payment, prizes can only be added to: more placements or categories, more cash, or more items (trophy, medal, certificate, other). A prize already there can't be removed, lowered or lose an item.
- An organizer who wants to stop entries before the deadline closes registration instead.
- The schedule has at most 50 items, all within the tournament's dates. A draft is checked again when it's published.
- The details, fees, prizes and schedule of one edit are saved together: if one is refused, nothing is saved.
- **Planned (#1173):** registered players are emailed about changes that affect them, with one email for all the changes made within 15 minutes.

**Listing**

- A past tournament stays in the list for 30 days, then moves to the archive.

## Entry fees

- A fee is free or at least RM5. The early-bird price must be at least RM5 too.
- Every tournament has exactly one standard fee.
- It can also have fees by title, rating, age or nationality, several of each, and one OKU fee.
- A fee has one kind of condition. A player pays one fee, and must qualify for it.
- There is no fee for unrated players. An unrated player qualifies for a rating fee that has only a maximum.
- A paid fee can have an early-bird price and a late price. A free fee has neither.
- The early bird ends by the registration deadline. The late price starts 1 to 3 days before the registration deadline. If the deadline moves, the start of the late price moves with it, unless it has already started: then it stays on.
- The price is set when checkout starts, and doesn't change while the player pays.
- If the price went up while the register page was open, the player sees the new price and confirms again before paying. A lower price is charged without asking.

## Registration and payment

See [payment-flow.md](./payment-flow.md).

- A player has one registration per tournament.
- A checkout is for one tournament and 1 to 10 players.
- You can register yourself and the players you act for, and nobody else.
- Seats are held for 10 minutes while the payer pays. A held seat counts as taken.
- A payment that arrives after the 10 minutes still counts, and the player is registered.
- Payment is by FPX or DuitNow QR. A free checkout skips payment.
- A player who took a refund for a date change can't register for that tournament again.
- If an entry is paid for twice, the second payment is refunded in full automatically and the entry stays. The organizer is never paid for it. The payer and the admins are emailed.

## Cancellation, refunds and new dates

See [refund-flow.md](./refund-flow.md) and [reschedule-flow.md](./reschedule-flow.md).

**Cancelling a published tournament**

- The owner asks, with a reason. An admin approves or rejects, and a rejection needs a note.
- Registration is paused while a request is waiting, for paid and free entries. Players see "Registration is paused", not why. A player who had already started paying can finish. If the request is rejected, registration opens again, unless it has closed in the meantime.
- A request can't be approved once the tournament has started, in its own time zone. It's closed automatically, the organization is emailed, and the tournament goes ahead.
- Admins are emailed when a request is filed, and reminded of one still waiting 3 days and 1 day before the start.
- Every paid player gets back the full entry fee, except one whose bank already returned it (see Chargebacks under [Payouts](#payouts)). The organizer gives back their share and the platform its commission.
- It's refused while a payout is being sent, or after one was sent until the organizer has paid back enough to cover the refunds.

**Refunds**

- A player is refunded only when the tournament is cancelled, its dates change, the entry was paid for twice, or they were charged too much. A venue change doesn't give a refund, and neither does a player withdrawing.
- An entry is never refunded more than was paid for it.
- A platform admin can give part of a fee back to one player or many, with a reason they see (#1281). They keep their places, and a later cancellation refunds the rest. Our commission is worked out again on what they end up paying. It's refused while a payout is being sent, or after one until the organizer has paid back enough to cover it.
- Players paid for in one checkout get their money back in one refund, for the total. It succeeds or fails as a whole. Separate checkouts are refunded separately.
- A player whose bank already returned the money isn't refunded, for a cancellation or for new dates. If the dispute is later won, they are owed the refund again: a refund that was already waiting is then sent, otherwise an admin makes it by hand in CHIP.

**New dates after a player has paid**

- An organizer asks, with a reason, and an admin decides. Before the first payment the organizer simply edits the dates.
- The new start must be in the future, and at most 6 months after the original one.
- A tournament can be moved once. A rejected request doesn't count.
- A request still waiting when the tournament starts is closed automatically, and the tournament keeps its dates. Admins are emailed and reminded as for a cancellation. Registration stays open while it waits.
- It's refused once the tournament has started or been cancelled, or once a payout has been sent or is being sent.
- The deadline, the schedule and the early-bird and late dates move by the same number of days.
- It's refused when the schedule has items that don't fit in the new dates. The organizer changes the schedule first.
- Whoever paid has 3 days, or until the new start if that's sooner, to choose for each player in the checkout: keep the place, or take back what is left of the fee. No answer keeps every place.
- Only the payer chooses, even for a player they no longer look after (#1259). The other players see that the payer decides, and then what was chosen.
- The choices for a checkout are sent once and are final, for the players who stay too. A refund frees the seat. If the tournament is cancelled later, the players who stayed are refunded.
- A free entry, or one whose payment was charged back or already refunded, has nothing to refund, so it has no choice.

## Payouts

See [payout-flow.md](./payout-flow.md).

**Automatic**

- Sent 3 days after the tournament ends, for at least RM10.
- The organization must be approved, have a verified bank account, and have accepted the current Organizer Agreement.
- Held while a cancellation, a date change, a refund or a chargeback is open.
- If the CHIP Send balance is too low, payouts wait. One top-up is requested for all of them, with fees, and an approver must approve it in CHIP before 12 noon. The payouts go out on the next daily run.
- A failed payout is tried again the next day. After 3 failures in a row to the same bank account, it stops until the organization changes the account or an admin's payout by hand goes through. Admins are emailed about every failed payout.
- If CHIP completes a payout it had reported as failed, automatic or early, it's recorded and admins are emailed. A retry that hasn't gone out is stopped. If the retry goes out too, the organizer was paid twice and an admin recovers the second payout.

**Early**

- The owner can ask for up to 50% of net revenue in total before the tournament ends, with a reason. An admin decides.
- At most 2 per tournament, one at a time. A rejected request doesn't count.
- A request not reviewed before the tournament ends is closed automatically. The organizer is emailed, and the money goes out in the automatic payout.
- An early payout approved before the end is still sent. If its transfer fails after the end, the money goes out in the automatic payout too.
- Not available when the payout goes to another organization.

**To another organization**

- A tournament can nominate another approved organization to receive its payout. That organization has to accept.
- The choice locks at the first payment, or at the start date if that comes first. A nomination not accepted by then lapses, and the money goes to the organizer.
- Only the organizer can withdraw an accepted nomination. The nominee can't (#584).
- **Planned (#1177):** replacing the locking rule above.
  - An organization can be nominated only before the tournament is published.
  - Publishing with a nomination waiting for an answer keeps the tournament pending until the nominated organization accepts or declines. It has 3 days to answer, from when the organizer clicks Publish.
  - If it declines or doesn't answer in time, the tournament is published and the organizer receives the payout.
  - The organizer can withdraw the nomination while it's pending, which publishes the tournament at once.
  - A pending tournament can be edited as a draft can. Nominating a different organization means going back to draft first.
  - If the tournament can't be published any more when the wait ends, it goes back to draft and the organizer is emailed why.
  - Once published, who receives the payout is fixed: neither side can withdraw an accepted nomination.

**Chargebacks**

- The organizer loses their share and the platform its commission.
- The player stays on record as registered, but isn't eligible to play. The participant list marks them as not eligible for the organizer and platform admins, the participant export and the public starting rank leave them out, and they can't win a prize.
- Their seat is held while the dispute is open. Once it's lost, the seat is free for someone else.
- If the dispute is won, they're eligible again. If it had already been closed as lost, they take the seat back, even above the maximum.
- If the organizer was already paid, they owe the shortfall back.
- CHIP doesn't say when a dispute is lost, so an admin closes it by hand. Until then, admins are emailed about it every Monday.

**Records**

- Entries in the money ledger are never edited. A correction is a new entry.

## Prizes and winners

See [prize-flow.md](./prize-flow.md).

- The organizer pays the winners directly. The platform never collects or pays prize money.
- A prize has cash, items or both. An "other" item needs a description.
- A prize category's name is used once per tournament. Special prizes need at least one placed category beside them.
- A prize has one winner, and a player wins at most one prize per tournament.
- A winner must be a registered player of the tournament who is eligible to play.
- The organizer marks which prize categories and special prizes are for OKU players, with a checkbox. Only a player whose OKU card is approved when the winner is entered can win one. The tournament page tells players this before they register. After the first payment, a category already there can't be marked or unmarked.
- Winners can be entered and corrected on the last day and the 2 days after it. From the 3rd day the results are final.
- The organizer is reminded the day after the tournament ends, and again the next day, while any prize that a player could still win has no winner. The second reminder goes out on the last day winners can be entered, and says so. A prize that nobody won is left empty.
- After the first payment prizes can only be added to. They can't change once the tournament starts.

## Personal data

These rules follow Malaysia's Personal Data Protection Act 2010 (PDPA). A lawyer still has to confirm them before launch.

**What organizers see**

- An organizer sees and can export the players registered for their tournament: name, gender, date of birth, nationality, ratings and whether they are verified OKU.
- The export closes on the 3rd day after the tournament ends, when the results become final, in the tournament's time zone (#1181). For a cancelled tournament, that's the 3rd day after its planned last day. The organizer can still see the list on the tournament's page.
- Moving the end date moves that day.
- The Organizer Agreement says an organizer uses players' data only to run that tournament, and then deletes their copies.

**If data leaks**

- **Planned:** the Personal Data Protection Commissioner is told within 72 hours. If serious harm is likely, the people affected are told within 7 days after that.

**Data protection officer**

- **Planned:** one is appointed before the platform holds the data of more than 20,000 people, or the health or financial data of more than 10,000.

## Deletion and records

See [account-deletion.md](./account-deletion.md), [organization-offboarding.md](./organization-offboarding.md) and [audit-logs.md](./audit-logs.md).

**Accounts**

- An account is kept for 30 days after its owner asks for its deletion, then deleted by the next purge, which runs every two weeks (the 1st and the 15th). Until then, signing in brings it back (#1051). They are emailed when the deletion starts, when signing in cancels it and when the account is gone (#1052).
- An account that has paid is closed by that purge instead. Only what proves its payments is kept, and that is deleted when those records can be (see Records below).
- **Planned (#1182):** an account inactive for 60 months is deleted. Its owner is emailed 90 days, 30 days and 1 day before, and signing in keeps the account.
- An account can't be deleted while it acts for a dependent, owns an organization, holds a platform role, or has a payment, a refund or a tournament entry still to come. An owner first transfers the organization (#959) or deletes it (#676). An application still under review doesn't stop it: it's withdrawn.

**Players**

- A player is deleted completely with their account, whether or not they have a FIDE ID or a national rating ID.
- Our copy of their FIDE and national rating records stays. It is deleted only when someone emails privacy@mychesstour.com and asks for that. The national record comes back with the next import until the federation takes them off its list.
- Past entries stay without a name. From the moment the deletion starts, a prize they won shows the public "Deleted player".
- The profile of a dependent with no guardian and no account is kept, so the guardian can add them again, or they can claim it once they're 18 (#1038). It's deleted only when they or their last guardian ask.

**Organizations**

- **Planned (#676):** an organization can't be deleted while it has an upcoming or running tournament, or a payout it's still owed. Its tournaments aren't transferred to another organizer.
- **Planned (#676):** what happens once it's deleted:

| When                   | It has published a tournament                        | It never published one                 |
| ---------------------- | ---------------------------------------------------- | -------------------------------------- |
| At once                | Hidden from the public, and staff lose access        | Same                                   |
| After 30 days          | Contact details and staff list removed               | Everything removed, documents included |
| After 6 months         | Verification documents removed                       | –                                      |
| After at least 7 years | Money records removed                                | –                                      |
| Kept                   | Its name, on its past tournaments, which stay public | Nothing                                |

- The documents of a rejected application are deleted 30 days after the rejection, unless it's sent again.
- Documents aren't deleted while a payout is unfinished or a chargeback is open.

**Tournaments**

- A published tournament can be cancelled, never deleted.
- **Planned (#1176):** an organizer can delete a draft at any time. A draft not edited for 90 days is deleted automatically, with an email 14 days before.

**Records**

- Money records are kept for at least 7 years. **Planned (#1050):** the 7 years count from the end of the year in which the tax return covering them is filed, not from the payment.
- Audit logs, the history of who changed what, are kept for 1 year, money included.
- Bug reports are kept for good. A report loses its link to the account when the account is deleted. **Planned (#1183):** a report is deleted after 1 year. Its public GitHub issue stays, with no name, email or account in it. Personal details someone typed in a report are removed from both when they ask.
- There are no database backups yet, so there is no rule for them.
- A deleted account or organization is hidden from the public. Admins can still see it, and an organizer still sees the player in their own participant list.
- **Planned (#1172):** an invitation is deleted 30 days after it ended.

## Open questions

1. **Accounts that have paid.** An accountant confirms how the 7 years are counted. [database-schema-revised.md](./database-schema-revised.md) still counts from the last payment, and [account-deletion.md](./account-deletion.md) doesn't have the rule.
2. **Inactive accounts that can't be deleted (#1182).** An account that acts for a dependent or owns an organization can't be deleted, so what happens to it after 60 months isn't settled.
3. **The 60 months (#1182).** The Personal Data Protection Standard 2015 asks for a disposal schedule for data inactive for 24 months. A lawyer confirms that 60 is allowed.
