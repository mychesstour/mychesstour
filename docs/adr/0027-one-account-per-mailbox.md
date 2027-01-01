# 0027. One account per mailbox

- Status: Accepted
- Date: 2026-11-23
- Issue: #286
- Update (2026-12-14): since #992 `email_canonical` is set exactly when
  `email` is (`chk_users_email_canonical`), so a grandfathered `NULL` row can't
  exist any more; there were none to keep. "The address as typed is kept" now
  holds except for case: `set_users_email_canonical` lower-cases `email`
  before deriving the canonical form, and `chk_users_email_lower` backs it.
  `+tags` and dots are still kept as entered.
- Update (2026-12-14): since #1001 `email_canonical` is a stored generated
  column, `GENERATED ALWAYS AS (canonical_email(email))`, and refuses direct
  writes. `chk_users_email_canonical` and `set_users_email_canonical` are gone;
  the `lower_email` trigger (`lower_users_email`) only lower-cases `email`.
- Update (2026-12-22): since #1072 `canonical_email()` is in
  `0008_users_table.sql`, ahead of the generated column that uses it, and
  `lower_users_email` in `0009_users_functions.sql`. The partial unique indexes
  are named `uq_users_email_active` and `uq_users_email_canonical_active`.
- Update (2026-12-23): from the #1125 review, a deactivated account keeps its
  address. Deleting an account sets `deleted_at`, and its owner can bring it
  back by signing in before the purge (#1050, #1051). So the unique indexes,
  now `uq_users_email` and `uq_users_email_canonical`, cover every row, and
  `email_registered()` counts deactivated accounts: their owner signs in
  rather than signing up again. The mailbox is free once the purge deletes
  the account.

## Context

`idx_users_email_active` compared addresses as typed, after lower-casing. Gmail
delivers `test@gmail.com`, `test+123@gmail.com` and `t.e.s.t@googlemail.com`
to the same inbox, so one person could open as many accounts as they liked
with one mailbox, each passing email verification.

## Decision

- **Uniqueness is on the mailbox, not the address.** `canonical_email()`
  (`supabase/migrations/003_functions_triggers.sql`) lower-cases
  and trims the address, and drops a `+tag` sub-address on every domain. For
  `gmail.com` and `googlemail.com` only, it also drops dots and reads
  `googlemail.com` as `gmail.com`. A trigger stores the result in
  `users.email_canonical` on insert and whenever `email` changes, and
  `idx_users_email_canonical_active` keeps it unique among active users.
- **The address as typed is kept.** `users.email` and the auth user hold what the
  person entered. It's where mail goes and what they sign in with; the
  canonical form is only for comparing.
- **`+` is stripped on every domain, dots only on Gmail.** Outlook, iCloud,
  Fastmail, Proton, Zoho and Google Workspace all deliver `+tag` to the base
  address, and a mailbox whose name really contains `+` is vanishingly rare.
  Dots are significant everywhere except consumer Gmail, including Google
  Workspace domains. Yahoo's `-` disposable addresses aren't folded: hyphens are
  common in real addresses.
- **The database is the guard; the route asks first.** The signup route
  (`src/app/api/v1/auth/signup/create-account/route.ts`) calls
  `email_registered()` before creating the auth user, so a variant gets the
  usual `EMAIL_EXISTS` 409. If two variants race past that check, the unique
  index fails `handle_new_user`, which rolls the auth user back. That signup
  gets a 500, but no second account is created.
- **Existing duplicates were grandfathered, not merged.** The migration gave the
  oldest active account of each mailbox the canonical address and left the
  rest at `NULL`, which the index ignores. They keep working. Changing one's
  email recomputes it, so it can't be moved onto a taken mailbox.

## Consequences

- A canonical rule lives in SQL only. Anything else that needs to compare
  mailboxes (invitations, the waitlist) should call `canonical_email()` rather
  than reimplement it.
- Someone who really has two mailboxes differing only by `+tag` on a server that
  doesn't treat `+` as a sub-address can register only one of them.
- A support change of a user's email goes through the trigger, so it's refused
  if the new address's mailbox already has an active account.
