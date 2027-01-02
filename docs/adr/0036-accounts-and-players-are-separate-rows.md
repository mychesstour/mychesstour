# 0036. Accounts and players are separate rows

- Status: Accepted
- Date: 2026-12-14
- Issue: #1000, #861
- Supersedes: the identity bridge in [0022](0022-session-identity-and-audit-scope.md) (#504, #505)
- Update (2026-12-22): since #1072 the schema is in `0008_users_table.sql`,
  and `player_profiles` is split into `players` (`0031_players_table.sql`) and
  `player_details` (`0035_player_details_table.sql`). `app_user_id()` is gone
  (#1076): SQL reads the caller's account as `(SELECT auth.uid())`.
- Update (2026-12-22): since #1082 the code reads and writes `players`, so
  every rule below that names `player_profiles` now names `players`: a new
  table about a person references `players(id)`, and the members list embeds
  `users!fk(email, ...players!user_id(first_name, last_name, avatar_path))`.
  The avatar moved from `users` to `players` (`players/<player id>/…`).
- Update (2026-12-22): since #1090 `account_claims` is `account_handover`
  and `link_claimed_account` is gone. `start_account_handover` starts or
  renews a handover in one transaction. `handle_new_user` always creates a new
  player, so the accept route (`completeAccountHandover` in
  `src/services/guardianship/account-claims.ts`) creates the verified login,
  then calls `accept_account_handover` (`0069_account_handover_functions.sql`).
  In one transaction it deletes the player row signup just made, sets
  `user_id` on the dependent's row, marks the guardianship `claimed` and the
  handover `accepted`, and records the Terms. Making the login is a Supabase
  Auth call outside that transaction, so the route deletes the login when the
  function refuses. When the reply is lost it repeats the call, which is a
  no-op for the same login, and never deletes the login on a guess: that
  would delete the player's record too.
- Update (2026-12-29): a player with no account and no guardian can also be
  linked to an account they already have (#1038). `approve_profile_claim`
  (`0072_profile_claim_requests_functions.sql`) moves what the account's newer player holds
  onto the old one, deletes the newer one and sets `user_id` on the old one,
  so the older player id is the one that stays.
- Update (2027-01-02): since #1231 a player's public profile is at
  `/players/[playerId]`, and the starting rank links to it. `/profile` is only
  the signed-in player's own.

## Context

`users` used to hold two kinds of row. A self-signup account had an
`auth_user_id`; a dependent a guardian created (#504) had none until someone
claimed it (#505), and `account_type` told the two apart. Every person column
(`registrations.user_id`, `prize_awards.user_id`, the guardianship and claim
dependents) pointed at `users`, so a row with no login carried a name, a
contact address and a set of CHECKs saying which columns a managed row may
use. `users.id` and the auth id were equal only by convention, which is how a
route filtering by the auth id once passed every test (ADR 0015).

## Decision

**`users` is an account; `player_profiles` is a person.** Schema in
`supabase/migrations/001_tables.sql` (first shipped as a timestamped
migration, folded into `001`–`007` with the rest of the #1000–#1005 stack).

- `users.id` is the Supabase Auth id: a foreign key to `auth.users(id)`,
  `ON DELETE CASCADE`. `auth_user_id`, `account_type`, the names and
  `contact_email` are gone, and `email` is always set.
- `player_profiles.id` is its own random uuid, even for a player who signs up,
  so no code can treat a user id as a player id and get away with it.
  `player_profiles.user_id` is the account that signs in as the player:
  `UNIQUE`, NULL for a dependent, `ON DELETE CASCADE`. The names and a
  dependent's `contact_email` live here.
- A column that names the person who plays or wins points at
  `player_profiles(id)` and is called `player_id` (`dependent_player_id`,
  `payee_player_id`). A column that names who acted keeps a user id: payers,
  guardians, members, roles, `helper_invitations.player_user_id`, every `*_by`
  and `audit_logs.changed_by`. `payments.user_id` is the account whose money
  the ledger row is.
- In SQL, `app_user_id()` is the caller's account, `app_player_id()` their
  player, and `can_act_for(p_player_id)` takes a player. In the app,
  `getAuthClaims().id` is the account and `getAppPlayerId()`
  (`src/services/supabase/permission.ts`) the caller's player. A route that
  takes a person in its path takes a player id: `/profile/[playerId]`,
  `/admin/oku/[playerId]`, `/api/v1/me/dependents/[id]`.
- Whether a player can sign in is `player_profiles.user_id IS NOT NULL`, shown
  to the app as `has_account`. Nothing reads an account type.
- Signup (`handle_new_user`) inserts the account and its player row. Claiming a
  dependent (`link_claimed_account`) creates the account and sets `user_id` on
  the existing player row, so the player keeps their id, entries and history.

## Consequences

- A user id and a player id are never interchangeable. The test doubles keep
  them apart: `lookupAppPlayerId` returns `playerIdFor(appUserId)`
  (`src/test/identity.ts`), so passing one where the other belongs fails a test.
- Deleting an account deletes its player row; financial rows keep their
  amounts with `player_id` set to NULL. A dependent is deleted by deleting the
  player row ([account-deletion.md](../wiki/account-deletion.md)).
- Embeds that need an account's name go through its player row:
  `users!fk(email, ...player_profiles!user_id(first_name, last_name))`.
  PostgREST types a spread as nullable, so the reader handles a missing name.
- A new table about a person references `player_profiles(id)`; a new table
  about who did something references `users(id)`.
