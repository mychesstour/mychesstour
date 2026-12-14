# MY Chess Tour — Roles & Permissions (RBAC)

> Reference for the platform's access-control model: the roles, the permission
> keys, how they map, and where each is enforced. Authorization is **data-driven**
> (roles + permission keys in tables), not hard-coded enums — read this alongside
> [authentication-flow.md](./authentication-flow.md) (§7 covers the permission
> gates) and the SQL source of truth in `supabase/migrations/`.
>
> **Source of truth:** roles/permissions/mappings are inserted by
> `supabase/migrations/007_rbac.sql`; the check functions live in
> `supabase/migrations/003_functions_triggers.sql`; the row-level policies that consume
> them are in `supabase/migrations/004_rls.sql`. This doc reflects that code — if it ever
> disagrees with the migrations, the migrations win.

## Table of contents

1. [The model](#1-the-model)
2. [Roles](#2-roles)
3. [Permissions](#3-permissions)
4. [Role → permission matrix](#4-role--permission-matrix)
5. [How a check is evaluated](#5-how-a-check-is-evaluated)
6. [How roles are assigned](#6-how-roles-are-assigned)
7. [Notes, nuances & gaps](#7-notes-nuances--gaps)

---

## 1. The model

Three tables define the entire scheme:

| Table | What it holds |
|---|---|
| `roles` | Named roles, each with a **scope**: `global` or `organization`. |
| `permissions` | Named permission **keys** (e.g. `tournament.edit`). |
| `role_permissions` | Many-to-many: which permission keys each role grants. |

Roles are attached to users in two places, one per scope:

- **`user_global_roles`** — grants a **global** role platform-wide (the platform
  admin). Not tied to any organization.
- **`organization_memberships`** — grants an **organization** role *within one
  org*. The same user can hold different org roles in different orgs.

A permission is therefore always evaluated **in a scope**: globally (do you have
this platform-wide?) or per-org (do you have this *in org X*?).

---

## 2. Roles

Inserted by `supabase/migrations/007_rbac.sql`. There are **4 roles**:

| Role | Scope | Attached via | Who has it |
|---|---|---|---|
| `platform_admin` | `global` | `user_global_roles` | MY Chess Tour staff — reviews organizer applications, OKU verifications, tournament cancellations. |
| `owner` | `organization` | `organization_memberships` | The person who applied for and created the organization. Full control of the org. |
| `admin` | `organization` | `organization_memberships` | A trusted org member with almost all org powers (see matrix). |
| `member` | `organization` | `organization_memberships` | View-only org member. |

There is exactly **one** global role today (`platform_admin`). The other three are
organization-scoped and only mean anything inside the org they were granted in.

---

## 3. Permissions

**13 permission keys**, inserted by `supabase/migrations/007_rbac.sql`:

| Key | Scope it's used in | Meaning |
|---|---|---|
| `platform.manage` | global | Platform administration. Treated as the master key — the "Platform admins can view" RLS policies and every `/admin` gate check this. |
| `org.manage` | organization | Edit the organization itself (profile, settings) and manage its members' roles. |
| `org.invite` | organization | Invite members to the organization, and resend or revoke pending invitations. |
| `tournament.create` | organization | Create tournaments (drafts) for the org. |
| `tournament.edit` | organization | Edit the org's tournaments (and publish them). |
| `tournament.delete` | organization | Destructive tournament actions — cancel/close. Gates the cancellation-request RLS. |
| `tournament.view` | organization | View the org's tournaments, including drafts. |
| `registration.view` | organization | View the participant roster for the org's tournaments. |
| `payment.view` | organization | View the payments/payout figures for the org's tournaments. |
| `refund.manage` | organization | Manage refunds for the org's tournaments. |
| `bank_account.manage` | organization | Read and replace the org's payout bank account. **Owner only** — narrower than `org.manage` on purpose (see below). |
| `payout.view` | organization | See the org's payouts, including payouts where it is the beneficiary, and a platform-distributed prize pool's funding and awards (#523). Bank details are not part of this. |
| `payout.request` | organization | Anything that moves money for the org: nominate or accept a payout beneficiary, request an early payout, create a sponsor's prize-funding link, enter a prize winner (#523). **Owner only.** |

---

## 4. Role → permission matrix

Straight from the `role_permissions` inserts in `supabase/migrations/007_rbac.sql`:

| Permission | platform_admin | owner | admin | member |
|---|:---:|:---:|:---:|:---:|
| `platform.manage`   | ✅ | — | — | — |
| `org.manage`        | — | ✅ | — | — |
| `org.invite`        | — | ✅ | ✅ | — |
| `tournament.create` | — | ✅ | ✅ | — |
| `tournament.edit`   | — | ✅ | ✅ | — |
| `tournament.delete` | — | ✅ | — | — |
| `tournament.view`   | — | ✅ | ✅ | ✅ |
| `registration.view` | — | ✅ | ✅ | ✅ |
| `payment.view`      | — | ✅ | ✅ | — |
| `refund.manage`     | — | ✅ | ✅ | — |
| `bank_account.manage` | — | ✅ | — | — |
| `payout.view`       | — | ✅ | ✅ | — |
| `payout.request`    | — | ✅ | — | — |

**Reading the matrix:**

- **`platform_admin`** holds only `platform.manage`. It does **not** hold any
  org-scoped keys — cross-org admin access comes from the dedicated "Platform
  admins can view" RLS policies (reads) and app-layer `platform.manage` checks, *not*
  from the org permission tables. (The comment "implies all" in 007 is conceptual,
  not a table row.)
- **`owner`** holds every organization permission — full control of its org.
- **`admin`** = owner **minus `org.manage`, `tournament.delete`,
  `bank_account.manage` and `payout.request`**. So an org admin can run
  tournaments, manage members/refunds and see payouts, but cannot change the
  organization's own settings/roles, cannot cancel/close a tournament, and cannot
  see or redirect where the organization's money is paid out. An org admin can
  see a prize pool but not fund it or name its winners.
- **`member`** is view-only: `tournament.view` + `registration.view`.

**Why `bank_account.manage` is separate from `org.manage`.** The two are held by
the same role today, so the split buys nothing at runtime — it buys something
the first time the roles diverge. `org.manage` is "edit the organization"; being
able to point its payouts at a different account is a materially different
power, and payout redirection is the fraud this whole area is defending against.
Folding it into `org.manage` would mean any future role granted profile editing
silently inherits it. The RLS policy on `organization_bank_accounts`
(`004_rls.sql`) and both `/bank-account` API verbs check this key and no other,
and there is deliberately **no general org-member SELECT** on that table.

---

## 5. How a check is evaluated

### 5.1 The DB functions (`003_functions_triggers.sql`)

```
has_global_permission(permission_key)
  → has_global_permission_for_user(app_user_id(), permission_key)
  → EXISTS user_global_roles → role_permissions → permissions WHERE key = permission_key
has_org_permission(org_id, permission_key)
  → has_org_permission_for_user(app_user_id(), org_id, permission_key)
  → EXISTS organization_memberships (in that org) → role_permissions → permissions WHERE key = permission_key
```

All are `SECURITY DEFINER STABLE`, so they can be called from RLS without
recursion. The supporting helper `is_org_member(org_id)` (membership of any role)
breaks RLS recursion.

**The client-callable helpers check the caller only (#952).**
`has_global_permission`, `has_org_permission` and `is_org_member` have to be
executable by `anon` and `authenticated`, because RLS policies call them, so they
take no user id: they always check `app_user_id()`. A server function that checks
a user it was given (`p_user_id`, `p_admin_id`, `p_invited_by`) calls
`has_global_permission_for_user` / `has_org_permission_for_user` instead, which
only `service_role` can execute. `supabase/tests/function_privileges.sql` P6
fails if a client-callable function takes a user id.

**A server function checks the user it acts for (#1002).** A server-only function
that takes the acting user's id checks that user's permission itself, with the
permission its route checks, instead of trusting the route to have done it:
`assert_platform_permission(user, 'platform.manage')` in every admin function
(the `review_*` functions, `close_chargeback`, `record_manual_prize_return`, the
commission changes, `record_payout_adjustment`, `queue_payout`), and
`assert_org_permission(user, org, permission)` in the organization ones
(`set_organization_bank_account`, the winner and prize-award functions,
`request_early_payout`, the payout nominations and the invitations). Both raise
42501. A system caller (the payout sweep) passes no actor, and `queue_payout`
checks its actor only when one is given. So the route's check and the
function's check are two layers, and a route that forgets one still can't act
for a user without the permission.

Every function in `public` pins `search_path` (P5), and SECURITY DEFINER trigger
functions aren't executable by the client roles. `pg_graphql` is dropped: the API
is PostgREST only.

### 5.2 Two enforcement layers

1. **Row-Level Security (`004_rls.sql`)** — the database itself, for **reads
   only**. Policies call `has_org_permission` / `has_global_permission`. Every
   table has a "Platform admins can view …" `FOR SELECT` policy keyed on
   `platform.manage`. Example: a published tournament is publicly selectable,
   but drafts are visible only to members with `tournament.view`. Clients can't
   write to any table at all (see "Clients can't write to tables" below).
2. **App layer (`src/services/supabase/permission.ts`)** — `hasOrgPermission`,
   `hasGlobalPermission`, and their `require*` throwing variants wrap the same
   RPCs for use in API routes and server components. `/admin/*` pages and API
   routes gate on `has_global_permission('platform.manage')`, called with the
   session client so it checks the signed-in user.

> ⚠️ **Not every route checks a permission *key*.** Several
> organizer/tournament routes gate on the **role name directly** (owner/admin)
> rather than a permission key — e.g. `publish`, `PATCH` (edit),
> `close-registration`, `cancel` and `participants/export` all require
> `roles.name IN ('owner','admin')` (inline in publish/PATCH, the others through
> `authorizeTournamentManager` in `tournaments/[id]/_lib/authorize.ts`).
> This is why an org **admin can cancel/close a tournament via the API even
> though they lack `tournament.delete`**: nothing checks that key since the
> cancellation-request INSERT policy was dropped (#951), and the API path is
> role-name gated. If cancel should be owner-only, tighten those routes to check
> `tournament.delete`.

At the app layer, these keys are consulted: `platform.manage`, `org.manage`,
`org.invite`, `tournament.create`, `tournament.edit`, `tournament.view` (the
prize-funder contacts route), `refund.manage` (whether the manage page shows the
tournament's refunds), `bank_account.manage`, `payout.view` and
`payout.request`. `registration.view` and `payment.view` are enforced only
through **RLS** read policies, and `tournament.delete` is checked nowhere.

## Whose id is being checked (#501, #1000)

There are two kinds of id, and every helper says which it takes:

- An **account** is a `users` row. `users.id` *is* the Supabase Auth id
  (`auth.users.id`, foreign key, `ON DELETE CASCADE`), so the JWT `sub` names
  the account directly. Roles, memberships, payers, guardians and every `*_by`
  column hold account ids.
- A **player** is a `player_profiles` row with its own random id.
  `player_profiles.user_id` is the account that signs in as that player, NULL
  for a dependent who has no login. Registrations, winners, prize awards,
  player bank accounts, consents and OKU cards hold player ids. A player who
  signs up gets a fresh id too, so a user id is never mistaken for a player
  id.

The helpers:

- **`app_user_id()`** (`003_functions_triggers.sql`) is the caller's account
  id: `auth.uid()`, when a `users` row exists for it. It is `STABLE`, so
  Postgres evaluates it once per statement rather than once per row, and
  returns NULL for an unauthenticated session or one with no account row,
  which makes every comparison fail closed. **`auth.uid()` appears nowhere
  else in the schema**, not in a policy and not in a storage policy. The
  app-side twin is `lookupAppUserId` (`src/services/supabase/identity.ts`).
- **`app_player_id()`** is the caller's own player id. The app-side twins are
  `lookupAppPlayerId` and the request-cached `getAppPlayerId()`
  (`src/services/supabase/permission.ts`).
- **`can_act_for(p_player_id)`** answers "may the caller act on this player's
  behalf": the player is the caller's own, or the caller holds an `active`
  guardianship of them (#707). A revoked or claimed guardianship stops
  counting at once, and a dependent never gains access to their guardian. Used
  by the `player_profiles`, `registrations`, `payments`, `refunds`,
  `player_bank_accounts`, `sensitive_data_consents` and `prize_awards` read
  policies, and by the OKU card storage policy on `players/<player id>/`.
  `supabase/tests/guardian_access.sql` covers it.

> ⚠️ **Four policy groups deliberately do NOT use `can_act_for()`** and must not
> start: `users`, `user_global_roles`, `organization_memberships`, and the
> own-account `audit_logs` policy. Acting on someone's behalf must never confer
> their platform-admin role or org membership. Each carries a comment saying so
> at the policy site; `supabase/tests/players_vs_users.sql` scenario I5 and
> `guardian_access.sql` A2 are the regression guards.

### Clients can't write to tables

`anon` and `authenticated` hold **no INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES
or TRIGGER privilege on any table or view in `public`**, and every RLS policy is
`FOR SELECT` (#951). Every application write goes through the service-role client
(API routes and SECURITY DEFINER functions), which checks permissions in code and
sets the audit context. Browser code only writes to Storage, under the bucket
policies in `005_bucket_policies.sql`.

- `004_rls.sql` revokes the privileges on every
  table, and in the default privileges, so a table a later migration creates
  starts without them.
- Platform-admin policies are SELECT only too: an admin's writes go through the
  `/admin` routes, never raw PostgREST.
- `supabase/tests/table_privileges.sql` fails if a client role gains a write
  privilege on any public table or view, or if a non-SELECT policy appears.

#### Why `users` has no UPDATE policy

`users` was the first table locked down. It used to have a blanket
`USING (app_user_id() = id)` UPDATE policy with no column restriction. Postgres
reuses an UPDATE policy's `USING` as its `WITH CHECK` when none is given, and
`app_user_id()` is `STABLE` (resolved against the pre-update snapshot), so that
check only ever pinned `id`. Every other column was writable through PostgREST
by anyone holding that user's JWT, including the verification flag
(self-verify, skipping the emailed code).

With no client write privilege on any table (#951), nothing a session sends
can change `users.id`, `users.verified_at` or `player_profiles.user_id`, the
link between an account and its player. `supabase/tests/players_vs_users.sql`
scenario I6 checks all three.

In application code, `AuthIdentity.id` is the **`users.id`** and
`AuthIdentity.authUserId` is the JWT `sub`: the same value, once the account row
exists. Code that needs the caller's player asks for it with `getAppPlayerId()`;
it never derives a player id from a user id.

---

## 6. How roles are assigned

| Role | How a user gets it |
|---|---|
| `platform_admin` | Inserted into `user_global_roles` directly (no self-serve path). The seed grants it to `chip-review@gmail.com`; in production it's a manual grant. |
| `owner` | Granted **atomically on organizer-application approval**: `review_organization_application()` inserts the applicant's `owner` membership when a platform admin approves the org. |
| `admin` / `member` | Granted via the org's member-invite flow (`POST .../members/invite`) — needs `org.invite`. It creates an invitation, not a membership: the invitee gets the role only by accepting it, signed in as the invited address, within 30 days (#121). Role changes go through `PATCH .../members/[id]` (needs `org.manage`). |

Constraints worth knowing: you cannot change or remove **yourself**, and `owner`
is **not assignable** through the members UI (it's set only by the approval RPC).

The database holds two of these rules itself (#960):

- A membership or invitation can only carry an `organization`-scope role. Both
  tables have a `role_scope` column fixed to `organization`, and their FK is
  `(role_id, role_scope)` → `roles (id, scope)`, so `platform_admin` can't be
  stored there.
- An organization with members has exactly one owner. The deferred constraint
  trigger `enforce_single_owner` checks at commit, so a transfer can swap two
  roles in one transaction. It refuses removing or demoting the last owner
  (`ORG_OWNER_REQUIRED`, which `PATCH`/`DELETE .../members/[id]` answer with
  409) and adding a second one (`ORG_SINGLE_OWNER`). Deleting the owner's
  account is refused the same way while other members remain, until ownership
  has moved (#959).

---

## 7. Notes, nuances & gaps

- **`platform.manage` is the master key by convention**, implemented as a
  per-table "can view" RLS policy (reads) + app-layer checks — not as a role that
  literally holds all other keys. Adding a new table means adding its own admin
  SELECT policy; there is no automatic inheritance.
- **`admin` ≠ `owner`.** The four differences are `org.manage` (org settings +
  role management), `tournament.delete` (cancel/close, at the RLS layer),
  `bank_account.manage` (the payout account) and `payout.request` (anything that
  moves money). Everything else is identical.
- **`member` is genuinely read-only** — it cannot create, edit, invite, or see
  payments; only tournaments (incl. drafts) and rosters.
- **One global role only.** There is no finer-grained platform staff role (e.g. a
  read-only auditor); `platform_admin` is all-or-nothing.
- **`refund.manage` only decides what the manage page shows.** It gates the
  refund RLS policies, and the manage page checks it before listing a
  tournament's refunds (#511). Yet the one path that actually moves money back —
  cancellation refunds ([refund-flow.md](./refund-flow.md)) — is authorised as a
  *platform* admin approving a cancellation and executes through `supabaseAdmin`
  (service role), which bypasses RLS entirely. Its first real consumer would be an
  organizer-initiated refund from the participant roster (#510).
- **`payouts` has no client write path.** `payout.request` is checked by the API
  routes and the nomination functions, not by an RLS INSERT policy: a policy can't
  check the row's columns, so it would let an owner insert an already-approved
  payout. Sending the money itself needs no org permission at all: it is triggered
  by a platform admin or the sweep, through the service role.
- **Roles are fixed data.** The four roles and thirteen permissions are seeded, not
  user-editable; changing them means a migration, not a UI action.
