# Prize flow (organizer-paid prizes)

How a tournament's prizes are declared, how its winners are recorded and shown, and who pays them. **The organizer pays their own winners, off-platform.** MY Chess Tour never collects, holds or pays out prize money.

> The platform prize pool (#523: sponsors paying prize money in through CHIP, the platform paying winners through CHIP Send, returns to funders, the claim deadline) was dropped with the revised schema (#1072, decided 2026-12-20). Its tables, functions, routes, pages and emails are gone; `tournaments.status` no longer has `pending_funding`.

Entry fees never fund prizes. Since the revised schema (#1107) a prize no longer records where its money comes from: the organizer pays, so there is no funding source or funder name to disclose.

## Declaring prizes

A tournament's prizes are rows (#1106, #1107):

- **`tournament_prize_categories`**: a named category (Open, Best Under-1500, …) in display order (`sort_order`). It holds at least one prize: the wizard, the routes and `replace_tournament_prizes` (`INVALID_PRIZES`) refuse an empty one.
- **`tournament_prizes`**: one prize in a category. A placed prize has a `placement` (1, 2, 3, …, unique within its category); a **special prize** is a category holding a single prize with no placement. A prize has cash (`cash_cents`, above zero), items (`prize_item`: trophy, medal, certificate, other) or both; "other" needs a `description`.

The wizard's Prizes step edits placed categories and special prizes; both the create route and `PATCH` (through `update_tournament`, together with the rest of the edit) send the whole set to `replace_tournament_prizes(tournament, user, categories)`, which deletes and re-inserts every category and prize. The table's CHECKs and unique indexes are the rules, so a bad prize fails with its constraint's name (`400`); `prizeCategoriesFromInput` (`src/lib/tournaments/prizes.ts`) mirrors them so the route can answer first. Special prizes can't be a tournament's only prizes (publish refuses with `prizeStructure`). Once any prize has a winner the set is frozen: `replace_tournament_prizes` refuses with `PRIZES_FROZEN` (`409`). From the first payment the set can only be added to: `PRIZES_REDUCED` (`409`) refuses less cash, or a prize, item or description taken away (see [tournament-editing.md](./tournament-editing.md)). From the start date the route refuses any change. The wizard picks items with checkboxes and a description, and a category it can't show (a placed prize beside one without a placement) is sent back unchanged. See [ADR 0014](../adr/0014-prize-declarations.md).

## Winners of every tournament (#831)

Every published tournament that declares prizes gets a **Winners** section on the manage page from its last day of play (venue timezone).

- **Entering.** `POST .../winners` with `{player_id, prize_id}` → `record_tournament_winner(tournament, prize, player, entered_by)` sets the prize's `winner`, `winner_entered_by` and `winner_entered_at`. It moves no money and nothing reviews it.
- **Checks.** Published, not cancelled, no cancellation under review, from the last day of play, a prize of this tournament (`404` otherwise), a winner with a confirmed registration whose fee wasn't charged back (`charged_back_registrations`). **One winner per prize**: the arbiter's final standings, after tie-breaks, give every placement to one player. A prize that already has a winner is `23505`, and so is a player who already won a prize in the tournament (#901, the `uq_tournament_prizes_one_per_player` index).
- **Corrections.** `DELETE .../winners/[prizeId]` → `remove_tournament_winner` clears the prize's winner so the right player can be entered.
- **A winner's account is deleted.** The prize stays. The foreign key clears `winner`, and the `clear_winner_entered_by` trigger clears `winner_entered_by` with it; `winner_entered_at` stays, which tells it from a prize that never had a winner.
- **Final from the 3rd day.** Results can be corrected on the last day of play and the 2 days after it; from the 3rd day after the last day of play (`results_final_on(end_date)`, venue timezone) both functions refuse with `results_final`, so published results stop changing. After that a wrong result is a support request. (`RESULTS_CORRECTION_DAYS` in `src/lib/tournaments/winners.ts` matches it.)
- **Permission.** `winner.update`; reading them is `tournament.read`.
- **Audit.** The prize row's `audit_trail` trigger keeps every entry and removal (the old and new `winner`) in `audit_logs`, scoped to the organization through the tournament.

### Showing the winners to players (#833)

The public tournament page (`/tournaments/[slug]`) gets a **Winners** tab once at least one winner is recorded (`loadPublicWinners`, `src/services/prizes/public-winners.ts`). It lists each prize that has a winner, in the tournament's display order, with its winner and its cash where there is some.

- **Names only.** Each winner is shown by the name the starting rank shows (first and last name).
- **Read live.** The winners are read on each request, outside the cached tournament document (as the starting rank is), so entering or removing a winner shows at once and there is no cache entry to invalidate. They are only read from the last day of play.
- **Past tournaments.** The tab works on any published tournament's page, so it covers the 30-day past list now and the archive later (#620).
- **Visibility.** A prize, and its winner, is readable wherever its tournament is (`tournament_prizes` RLS follows `tournaments`), so a published tournament's winners are public.

### Reminding the organizer (#832)

`tournaments_awaiting_winners(organization)` lists the published tournaments that declare a prize (`declares_prizes`), have no cancellation under review, are inside the results window, and still have a winner to enter. `winners_missing` says how many: the prizes with no winner, but no more than the players who could still win one (confirmed, not charged back, without a prize there), because a player wins one prize at most.

- **Email.** The daily payout run's last pass (`winnerReminders`, `src/services/prizes/winner-reminders.ts`) calls `claim_winner_entry_reminders` and emails the organization's owners and admins `winners-reminder`, linking to the manage page's Winners section. The first goes out the day after the last day of play; a second goes the day after the first if any winner is still missing, so both land before the results are final on the third day; then no more. Each says how many winners are missing and the last day to enter them, which is the day the second goes out. Both days are the venue's calendar days (the tournament's `timezone`). Each is recorded in `winner_entry_reminders` (`481_winner_entry_reminders_table.sql`, #1120; was `winner_reminders`, with stage `winner_entry_reminder_stage`) before it is sent, so a rerun never sends it twice, and a failed send isn't retried.
- **Dashboard.** The organization dashboard shows "Enter the winners of …" for the same tournaments from the last day of play (`GET /api/v1/organizations/[orgId]/winners-due`, `winner.update`).

## Known limits

- **The legal texts still describe the platform prize pool.** The Organizer Agreement (clause 2 and the prize-pool clauses), the Terms (section 5) and their summaries in `src/lib/reference/legal.ts` need a new version of both documents. Until then the app offers nothing they describe.
- The platform doesn't check that the organizer paid a winner. A winner who wasn't paid takes it up with the organizer, or with support.
