# 0045. One national rating ID per country

- Status: Accepted
- Date: 2026-12-30
- Issue: #1247

## Context

A player had one national rating ID, which was always an MCF ID. A player can
belong to more than one national federation, and a national-rated tournament is
rated by the federation of the country it's played in.

## Decision

- **A player has at most one national rating ID per country,** in
  `player_national_rating_ids`, each confirmed or not on its own
  ([ADR 0041](0041-an-mcf-id-can-be-used-before-it-is-listed.md)).
- **A national-rated tournament reads the ID and rating of its `venue_country`:**
  at checkout, in the starting rank, the participant list and the export. An ID
  or rating from another country doesn't stand in for it.
- **An ID can be added for any country.** We only import Malaysia's list
  ([ADR 0040](0040-mcf-ratings-are-imported-from-its-published-list.md)), so the
  others stay unconfirmed and have no rating. The profile page says so.
- **The app says "national", not "MCF".** The import, its workflow and the legal
  documents still name MCF, because they are about MCF itself.
- **It's called a national rating ID,** in the app and in the code. "National
  ID" can be read as an identity card number, which we also ask for
  ([ADR 0042](0042-identity-number-hashing.md)).

## Consequences

- A national-rated tournament outside Malaysia treats every player as unrated
  until we import that country's list. A maximum rating doesn't stop anyone
  there.
- Importing another list needs a parser and one more country in
  `src/lib/reference/national-ratings.ts`. No table changes.
