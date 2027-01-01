# 0043. A FIDE ID can be used before FIDE lists it

- Status: Accepted
- Date: 2026-12-28
- Issue: #1193
- Update (2027-01-01): the starting rank now shows an unconfirmed ID, with the
  player as unrated (#1310). Left out, the player looked as if they had no ID.
  The public profile still leaves it out. The ID isn't a link to FIDE's site
  until it's confirmed, because a mistyped number could open someone else's
  profile.

## Context

A player who has just got a FIDE ID has it before we can look it up. The ID was
refused as not found, and a FIDE-rated tournament refused the player.
[ADR 0041](0041-an-mcf-id-can-be-used-before-it-is-listed.md) solved the same
problem for MCF IDs.

## Decision

The rules are those of ADR 0041, with a flag of the same kind,
`players.fide_rating_verified`: the player is asked to check the number, it is
saved as unverified, it's enough to enter a FIDE-rated tournament as an unrated
player, it isn't unique, it never expires, public pages leave it out, and
organizers see it marked. What differs:

- **An unlisted ID gets its rows.** Saving it adds a `fide_players` row and an
  empty `fide_ratings` row for the month, so the foreign key from
  `players.fide_id` stays. We have no name from FIDE yet, so
  `fide_players.name` is NULL until there is one. A row that already exists is
  left as it is.
- **The monthly FIDE sync verifies it.** `cron/fide-ratings` already looks up
  every player's FIDE ID and fills in the rows. When it finds an unverified ID
  under the player's name, it sets the flag. Players are looked up in the order
  they were added, so of two with the same number and a matching name, the
  first gets it.
- **The rating and title both wait for the flag:** in `current_fide_rating`, in
  `start_checkout` and in `ratingColumnsOf`.

[ADR 0028](0028-a-fide-id-must-carry-the-players-name.md) still decides what a
verified ID needs. An ID already listed under another name, one another player
has verified, and one that couldn't be looked up are still refused.

## Consequences

- Verifying can take until the sync after FIDE lists the player, so up to a
  month. Saving the ID again doesn't help: the forms leave an unchanged ID out.
- Listed under another name, it stays unverified and nobody is told. The player
  and the organizer see that it isn't confirmed.
- A made-up number gets a player into a FIDE-rated tournament, and could hide a
  rating from a maximum rating or a rating-based fee. The organizer sees that
  the ID isn't confirmed.
- A mistyped number leaves its nameless rows behind when the player corrects
  it. They name nobody, and the real owner's lookup fills them in.
- Anyone can read `players`, so an unverified ID isn't secret. It's only left
  out of our pages.
