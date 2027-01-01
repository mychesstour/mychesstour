# 0041. An MCF ID can be used before MCF lists it

- Status: Accepted
- Date: 2026-12-27
- Issue: #1192
- Update (2026-12-28): [ADR 0043](0043-a-fide-id-can-be-used-before-it-is-listed.md)
  does the same for FIDE IDs (#1193).
- Update (2026-12-30): an MCF-rated tournament no longer needs an MCF ID at all
  (#1257). Most don't require one, and a new player often has none. A player
  without one isn't eligible for national rating calculation, which isn't the
  same as unrated: an unrated player has an ID but no rating yet. We have no
  rating to check for either, so a rated player can also get past a maximum
  rating by leaving the ID out. We accept that, as we did for a made-up number.
- Update (2026-12-30): [ADR 0045](0045-one-national-rating-id-per-country.md) moves the
  ID to `player_national_rating_ids`, one per country (#1247). The rules here apply to
  each of them.
- Update (2027-01-01): the starting rank now shows an unconfirmed ID, with the
  player as unrated (#1310). Left out, the player looked as if they had no ID.
  The public profile still leaves it out.

## Context

A player who has just joined MCF has a valid ID that may not be on its rating
list yet, and we import that list once a month
([ADR 0040](0040-mcf-ratings-are-imported-from-its-published-list.md)). Until
then the ID was refused, and an MCF-rated tournament refused the player.

## Decision

- **An unlisted ID is saved as unconfirmed** after the player is asked to check
  the number: `players.national_rating_id` with `national_rating_verified`
  false. `national_players` holds only what MCF published, so there is no
  foreign key to it.
- **The import confirms it** when the ID is listed under the player's name
  (`verify_national_rating_ids`), with the name check from ADR 0040. Listed under
  another name, it stays unconfirmed.
- **It carries no rating and isn't shown on public pages.** The number may be
  listed as somebody else.
- **It isn't unique** until it's confirmed. A mistyped number must not stop its
  real owner. If two players with a matching name have the same number, the one
  added first gets it.
- **It's enough to enter an MCF-rated tournament,** and the player counts as
  unrated. That includes one with a maximum rating, which lets unrated players
  in.
- **It never expires.** The player can correct or remove it, and organizers see
  it marked in the participant list and the export, so they can ask MCF.

## Consequences

- Confirming can take until the import after MCF lists the player, so up to a
  month.
- A made-up number gets a player into an MCF-rated tournament. A rated player
  could use one to count as unrated and get past a maximum rating. The
  organizer sees that the ID isn't confirmed.
- An entry isn't checked again when the ID is confirmed. The player's rating
  shows from then on.
- Anyone can read `players`, so an unconfirmed ID isn't secret. It's only left
  out of our pages.
- The database no longer checks that a confirmed ID is on the list. The profile
  routes and `verify_national_rating_ids` do.
- FIDE IDs have the same gap (#1193) and aren't covered here.
