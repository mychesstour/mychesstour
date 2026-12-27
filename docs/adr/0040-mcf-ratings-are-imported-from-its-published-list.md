# 0040. MCF ratings are imported monthly from its published list

- Status: Accepted
- Date: 2026-12-27
- Issue: #1007

## Context

A player can only claim an MCF ID that has a row in `national_players`, and
nothing filled that table, so nobody could enter an MCF-rated tournament. MCF
has no API. Its [rating page](https://rating.malaysiachess.my/rating.aspx)
links one Excel 97-2003 file (`.xls`) with every member: about 3,700 rows and
870 KB in December 2026. The file is built on each download, and members who
registered that month are already on it.

## Decision

`importMcfRatings` in `src/services/national-ratings/import.ts` downloads the
file from `api/mcfratinglist.ashx`, the page's download link, and stores it.
The **Import MCF ratings** workflow calls it through
`/api/v1/cron/national-ratings`.

- **Once a month, on the 2nd,** at the same time as the FIDE refresh. It can
  also be run by hand from the Actions tab. `national_ratings` has one row per
  month: the file doesn't name its month, so it's the Malaysian month the import
  runs in, and a later import in the same month wins.
- **What's kept:** the ID, the name and the national rating. A rating of 0
  means unrated and is stored as `NULL`. MCF's birth years, clubs and FIDE
  columns are dropped.
- **One transaction** (`import_national_ratings`). A player missing from the
  list turns `inactive` and keeps their ratings. A list with fewer than half of
  the active players is refused as a broken download.
- **The `.xls` is read by our own code** (`src/services/national-ratings/xls.ts`),
  as [ADR 0004](0004-spreadsheet-exports.md) does for exports. It reads the
  text and number cells of the first sheet and nothing else. The `xlsx` package
  on npm is no longer updated and has known vulnerabilities, and the fixed
  versions aren't on npm.
- **An MCF ID needs the player's name**, as a FIDE ID does
  ([ADR 0028](0028-a-fide-id-must-carry-the-players-name.md)), or anyone could
  take a stronger player's rating. `matchesNationalName` ignores bin, binti,
  a/l, a/p, s/o, d/o and anak in the player's name, because MCF writes them for
  some members and not for others. A mismatch is refused with 422
  `MCF_NAME_MISMATCH`.
- **A deleted player isn't brought back.** `removed_national_players` keeps an
  HMAC-SHA256 of the country and ID with `IDENTITY_HASH_KEY`, the same secret as
  #1037, and the import leaves those IDs out. A plain hash wouldn't do: MCF
  publishes every ID, so each one could be hashed and compared.

## Consequences

- A member MCF lists after the 2nd isn't in `national_players` until the next
  month's import, unless someone runs it by hand.
- If MCF moves the file, renames the `ID_No`, `Name` or `rtg_nat` column or
  changes the format, the workflow fails and the last list stays in use.
- A name MCF spells differently, for example `Mohd` against `Muhammad`, is
  refused and needs support, as with FIDE.
- The account purge (#1050) has to add the hash to `removed_national_players`
  when it deletes a `national_players` row, and to set `IDENTITY_HASH_KEY` on
  the Workers and in `cloudflare.config.ts`. Until the table has a row, the
  import runs without the secret. After that it fails without it, rather than
  bring a deleted player back.
- The secret can't change once the table has rows: the old hashes would stop
  matching.
