# 0014. What a prize declaration must hold

- Status: Accepted
- Date: 2026-11-21
- Issue: #523, #675
- Update (2026-12-22): #1072's revised schema drops platform prize
  distribution (organizers pay their winners), and `declared_prize_funders`
  with it. Its code is gone too: `funderKey`, `declaredFunders`,
  `validateFunderContacts` and `prize_funder_contacts` no longer exist, so the
  last two Decision bullets and the Consequence are history. Funding sources
  and funder names stay, as a disclosure on the tournament page.
- Update (2026-12-22, #1106/#1107): prizes are rows now
  (`tournament_prize_categories`, `tournament_prizes`), not the
  `tournaments.prizes` document, and `prize-funding.ts` is gone. A prize has
  no funding source or funder name any more, so the first Decision bullet is
  history (the type is gone; entry fees still never fund prizes). Empty
  categories can't be saved (a category is its prizes). Special prizes still
  can't stand alone: `specialWithoutPlacings` in
  `src/lib/tournaments/prizes.ts` is the publish check.

## Context

[prize-flow](../wiki/prize-flow.md) records the governing rules: entry
fees never fund prizes, and the platform never pays out prize money it hasn't
collected. A few rules about the shape of `tournaments.prizes` sit underneath
them and are checked at publish.

## Decision

In `src/lib/tournaments/prize-funding.ts`, used by
`src/lib/tournaments/publish-validation.ts`:

- **No entry-fee source exists.** `PrizeFundingSource` is `sponsor`, `grant`
  or `organizer`, deliberately without `entry_fees`, so the rule is in the
  type and not only in a check. Every prize with money names its funder.
- **An empty category is a placeholder, not a promise.** A category with no
  prize entries needs no source, and doesn't count as a declared category.
- **Special prizes can't stand alone** (`validatePrizeStructure`). "Best
  Female Player" means the best female among the ranked finishers, so a
  tournament with special prizes must also declare the category they qualify.
- **Funders are matched by name**, ignoring case and outer spaces
  (`funderKey`). `declaredFunders` adds up each funder's share in the order
  they first appear, and is the twin of `declared_prize_funders` in
  `006_payment_functions.sql`, which decides what each funder is asked for.
- **A platform-distributed pool needs an address for every funder**
  (`validateFunderContacts`), because publishing sends each of them a payment
  link. The addresses are private, so they live in `prize_funder_contacts`,
  not in `tournaments.prizes`, which anyone can read once the tournament is
  listed.

## Consequences

- Changing how funder shares are computed means changing
  `declaredFunders` and `declared_prize_funders` together.
