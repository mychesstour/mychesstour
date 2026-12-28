# 0028. A FIDE ID must carry the player's name

- Status: Accepted
- Date: 2026-11-25
- Issue: #755
- Update (2026-12-13): since #956 the ratings are three columns,
  `fide_standard_rating`, `fide_rapid_rating` and `fide_blitz_rating`, in
  place of the `fide_rating` jsonb. A mismatch sets all three to null.
- Update (2026-12-14): since #1005 ratings and title live in `fide_ratings`,
  one row per FIDE ID and month, and the sync stores them whatever the name
  check says. The gate moved to the readers: `ratingColumnsOf` in
  `src/lib/fide/rating.ts` shows a FIDE rating or title only while
  `fide_name_verified` is true, so every reader applies this ADR in one
  place. `buildFideProfileUpdate` split into `saveFideRatings` and
  `fideNameCheck`, and an admin can no longer enter a title by hand.
- Update (2026-12-22): since #1082 the name check is no longer stored.
  `fide_name_verified`, `fide_verified_name` and `fide_rating_synced_at` are
  gone, and `fideNameCheck` with them. Every lookup and the monthly sync write
  FIDE's name and title to `fide_players`, and `ratingColumnsOf` matches the
  player's name against `fide_players.name` with `matchesFideName` (now in
  `src/lib/fide/name.ts`) each time it reads. A FIDE-side rename still hides
  the ratings and title from the next sync, and the save-time gate is
  unchanged. The profile's sync time is the current rating row's
  `updated_at`.
- Update (2026-12-28): since #1193 an ID that FIDE doesn't list yet can be
  saved with `fide_rating_verified` false. Its rating and title count for
  nothing until it's verified
  ([ADR 0043](0043-a-fide-id-can-be-used-before-it-is-listed.md)).
  `resolveNewFideId` is now `resolveFideId`.

## Context

[ADR 0019](0019-fide-ratings-are-scraped.md) had the name check only record a
flag. A new FIDE ID's ratings and title were imported whatever the FIDE
profile's name was, and `fide_name_verified = false` changed nothing. So any
player could enter a stronger player's ID and pick up that player's ratings
and title for eligibility and seeding. `fide_id` is set-once, so the borrowed
ID then stuck. When FIDE couldn't be reached, the ID was saved unchecked and
left for the monthly cron.

## Decision

A FIDE ID is accepted only when the FIDE profile's name matches the player's
name. The matcher stays as 0019 describes it: `matchesFideName` in
`src/services/fide/fide.ts`.

- **On save** (`resolveNewFideId` in `src/services/profile/profile-fields.ts`,
  used by `PATCH /api/v1/profile` and `PATCH /api/v1/me/dependents/[id]`):
  - A mismatch is refused with 422 `FIDE_NAME_MISMATCH` and nothing is saved.
    The message names the FIDE profile's name, which is public on
    ratings.fide.com, so a typo is easy to spot. Players can't edit their own
    names, so a genuine ID under a different spelling goes to support.
  - When FIDE can't be reached, the save is refused with 503
    `FIDE_UNAVAILABLE`. An unchecked ID is never stored.
- **Monthly sync** (`buildFideProfileUpdate` via `syncFidePlayer`): on a
  mismatch it records `fide_name_verified = false` and `fide_verified_name`,
  sets the three rating columns to null, and leaves `title` alone, since an admin may
  have entered it. `fide_id` is kept, so a FIDE-side rename doesn't wipe a
  player's real ID. Support decides what happens to it.

## Consequences

- Names that FIDE spells differently from the player's IC, for example `Mohd`
  against `Muhammad`, are refused and need support. Loosening the matcher
  loosens this gate too.
- A FIDE outage blocks anyone setting a FIDE ID, along with the rest of that
  profile save, until FIDE is back.
- IDs saved before this change aren't re-checked until the next monthly sync.
  That sync clears their ratings if the name doesn't match, but their
  `fide_id` stays, and `checkRatedRequirements` only checks that a `fide_id`
  exists.
