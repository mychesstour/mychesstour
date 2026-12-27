# 0042. Identity numbers are stored as a keyed hash

- Status: Accepted
- Date: 2026-12-28
- Issue: #1037

## Context

Two accounts could add the same person as two player records. Names and dates
of birth don't settle it, so every player gives a MyKad, MyKid or passport
number. We need to know when two numbers are the same, and never need to read
one back.

## Decision

- **We store an HMAC-SHA256 of the number,** keyed with the server secret
  `IDENTITY_HASH_KEY`, and its last 4 characters for display. A plain hash
  wouldn't do: there are few enough MyKad numbers to try them all.
- **The number is normalised first:** upper case, with everything that isn't a
  letter or a digit removed.
- **The country is hashed with the number,** because two countries can issue
  the same passport number. For a passport it's the player's nationality
  (`players.nationality`), so a passport needs one. A MyKad or MyKid is always
  Malaysian, whatever the holder's nationality. There is no column for the
  issuing country: it would repeat the nationality.
- **The hash is unique with its type** (`player_details`), so an equal MyKad
  and passport number don't collide.
- **The only national IDs accepted are MyKad and MyKid:** 12 digits, the first
  6 matching the date of birth (`src/lib/identity/document.ts`). Passports from
  any country are accepted, checked only for length.
- **The key must be the same wherever the same database is used,** so local
  development and previews use staging's.

## Consequences

- **The key can't be changed.** The numbers aren't stored, so a new key means
  asking every player again. If it's lost, new numbers no longer match old ones
  and duplicates go unnoticed.
- Someone who has both the key and the database can recover MyKad numbers by
  trying them all. The key is a Worker secret and never in the database.
- Someone with two documents can still have two records. So can someone with
  two nationalities who gives a different one each time.
- If support corrects the nationality of a player whose document is a passport,
  the document must be cleared and given again, because its hash has the old
  nationality in it.
- A mistyped number can take another person's place. Support corrects it.
