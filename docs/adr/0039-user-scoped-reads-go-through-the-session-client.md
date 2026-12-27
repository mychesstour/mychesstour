# 0039. User-scoped reads go through the session client

- Status: Accepted
- Date: 2026-12-27
- Issue: #966

## Context

Many reads of a caller's own data ran as the service role and relied on a
`.eq()` filter to keep other people's rows out. RLS never saw them, so a wrong
filter would have been a leak, and a missing policy went unnoticed because
nothing depended on it.

## Decision

A read goes through a client that RLS applies to, and the policy decides what
it returns.

- **Signed-in reads** use the session client (`createClient()`).
- **Public reads** use the anon client (`createAnonClient()`), which carries no
  cookies, so it also works inside `unstable_cache`.
- **A public page that needs one value from a locked table** calls a narrow
  SECURITY DEFINER function that `anon` may execute, listed in
  `supabase/tests/function_privileges.sql`. `public_player_facts` returns an
  age, not a date of birth.

`supabaseAdmin` reads only for:

- **Platform admin pages and routes**, after the permission check.
- **Work with no session**: cron, webhooks, emails, work that runs after the
  response, sign-in and sign-up, and the identity lookups of
  [ADR 0022](0022-session-identity-and-audit-scope.md).
- **Pages authorised by a token**: invitations, helper invitations, account
  claims.
- **Reads RLS can't express**, after the route's own check:
  - Row policies can't hide a column. The participant list shows an organizer
    some of `player_details`, and a player's reschedule request row carries the
    admin's review notes.
  - An organization's outgoing invitations and its members' email addresses. An
    invitation policy for staff would mix them into the list of invitations the
    same person has received.
  - A live checkout that someone else is paying for, and payment
    reconciliation.
  - Checks that would pass by mistake if a row were hidden, such as whether a
    slug, name, player ID or identity document is taken, or whether anyone has paid.

Writes are unchanged: they go through the service role
([roles and permissions](../wiki/roles-and-permissions.md)).

## Consequences

- A missing policy now shows up as an empty page, not as a leak.
- Joining `users` to reach another person's name returns nothing, because an
  account reads only its own `users` row. Look the name up in `players` by
  `user_id`.
- Someone outside an organization that isn't approved gets a 404 from its
  routes, not a 403: the organization's row is hidden from them.
- Unit tests mock the client, so they can't catch a missing policy.
  `supabase/tests/session_client_reads.sql` covers the policies and functions
  this added.
