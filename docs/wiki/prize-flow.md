# Prize flow (organizer-paid prizes)

How a tournament's prizes are declared, how its winners are recorded and shown, and who pays them. **The organizer pays their own winners, off-platform.** MY Chess Tour never collects, holds or pays out prize money.

> The platform prize pool (#523: sponsors paying prize money in through CHIP, the platform paying winners through CHIP Send, returns to funders, the claim deadline) was dropped with the revised schema (#1072, decided 2026-12-20). Its tables, functions, routes, pages and emails are gone; `tournaments.status` no longer has `pending_funding`.

Entry fees never fund prizes (`src/lib/tournaments/prize-funding.ts`). Every declared prize with money names where it comes from (sponsor, grant or the organizer's own funds) and, for a sponsor or grant, who: the tournament page shows it as a disclosure, nothing more.

## Declaring prizes

The wizard's Prizes step declares categories with placed prizes and special prizes (`prizes` on the tournament). Each prize with an amount needs a funding source and, unless the organizer funds it, a funder name (`validatePrizeFunding`, `src/lib/tournaments/prize-validation.ts`). Prizes may also have no money (trophies, medals, certificates). See [ADR 0014](../adr/0014-prize-declarations.md).

## Winners of every tournament (#831)

Every published tournament that declares prizes gets a **Winners** section on the manage page from its last day of play (venue timezone).

- **Entering.** `POST .../winners` → `record_tournament_winner` stores a row in `tournament_winners` (tournament, category and place, player, who entered it and when). It moves no money and nothing reviews it.
- **Checks.** Published, not cancelled, no cancellation under review, from the last day of play, a declared prize (`is_declared_prize`, any amount), a winner with a confirmed registration. Ties are several winners for one prize; the same player can't hold one prize twice (`23505`), and a player wins one prize per tournament (#901).
- **Corrections.** `DELETE .../winners/[winnerId]` → `remove_tournament_winner` takes a result back so the right player can be entered.
- **Final after 30 days.** Both functions refuse with `results_final` once 30 days have passed since the last day of play (venue timezone), so published results stop changing. After that a wrong result is a support request.
- **Permission.** `winner.update`; reading them is `tournament.read`.
- **Audit.** Entries and removals are audited under `tournament-winner.record` and `tournament-winner.remove`, scoped to the organization through the tournament.

### Showing the winners to players (#833)

The public tournament page (`/tournaments/[slug]`) gets a **Winners** tab once at least one winner is recorded (`loadPublicWinners`, `src/services/prizes/public-winners.ts`). It lists each declared prize in the order the tournament declares them, its winners in the order they were entered, and the declared prize money where there is some.

- **Names only.** Each winner is shown by the name the starting rank shows (first and last name).
- **Read live.** The winners are read on each request, outside the cached tournament document (as the starting rank is), so entering or removing a winner shows at once and there is no cache entry to invalidate. They are only read from the last day of play.
- **Past tournaments.** The tab works on any published tournament's page, so it covers the 30-day past list now and the archive later (#620).

### Reminding the organizer (#832)

`tournaments_awaiting_winners(organization)` lists the published tournaments that declare a prize (`declares_prizes`), have a confirmed player and no cancellation under review, are inside the results window, and have no winner yet.

- **Email.** The daily payout run's last pass (`winnerReminders`, `src/services/prizes/winner-reminders.ts`) calls `claim_winner_reminders` and emails the organization's owners and admins `winners-reminder`, linking to the manage page's Winners section. The first goes out the day after the last day of play; a second goes 7 days later if the winners are still missing; then no more. Each is recorded in `winner_reminders` before it is sent, so a rerun never sends it twice, and a failed send isn't retried.
- **Dashboard.** The organization dashboard shows "Enter the winners of …" for the same tournaments from the last day of play (`GET /api/v1/organizations/[orgId]/winners-due`, `winner.update`).

## Known limits

- **The legal texts still describe the platform prize pool.** The Organizer Agreement (clause 2 and the prize-pool clauses), the Terms (section 5) and their summaries in `src/lib/reference/legal.ts` need a new version of both documents. Until then the app offers nothing they describe.
- The platform doesn't check that the organizer paid a winner. A winner who wasn't paid takes it up with the organizer, or with support.
