# MY Chess Tour — Roles & Permissions (RBAC)

> Reference for the platform's access-control model: the roles, the permission
> keys, how they map, and where each is enforced. Authorization is **data-driven**
> (roles + permission keys in tables), not hard-coded enums — read this alongside
> [authentication-flow.md](./authentication-flow.md) (§7 covers the permission
> gates) and the SQL source of truth in `supabase/migrations/`.
>
> **Source of truth:** roles are inserted by `supabase/migrations/0002_roles_table.sql`,
> permission keys by `0004_permissions_table.sql`, and which role holds which key by
> `0006_role_permissions_table.sql`. The check functions live in
> `0013_user_global_roles_functions.sql` (global) and `0105_organization_staff_functions.sql`
> (organization); each table's `*_rls.sql` holds the read policies that call them. The
> permission matrices come from
> [database-schema-revised.md](./database-schema-revised.md#accounts-and-roles). This doc
> reflects that code — if it ever disagrees with the migrations, the migrations win.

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
| `permissions` | Named permission **keys** (e.g. `tournament.update`). |
| `role_permissions` | Many-to-many: which permission keys each role grants. |

Roles are attached to users in two places, one per scope:

- **`user_global_roles`** — grants a **global** role platform-wide (the platform
  admin). Not tied to any organization.
- **`organization_staff`** — grants an **organization** role *within one
  org*. The same user can hold different org roles in different orgs.

A permission is therefore always evaluated **in a scope**: globally (do you have
this platform-wide?) or per-org (do you have this *in org X*?).

---

## 2. Roles

Inserted by `supabase/migrations/0002_roles_table.sql`. There are **3 roles**:

| Role | Scope | Attached via | Who has it |
|---|---|---|---|
| `platform_admin` | `global` | `user_global_roles` | MY Chess Tour staff — reviews organizer applications, OKU verifications, tournament cancellations. |
| `owner` | `organization` | `organization_staff` | The person who applied for and created the organization. Full control of the org. |
| `admin` | `organization` | `organization_staff` | A trusted org member with almost all org powers (see matrix). |

There is exactly **one** global role today (`platform_admin`). The other two are
organization-scoped and only mean anything inside the org they were granted in.

---

## 3. Permissions

**65 permission keys**, inserted by `supabase/migrations/0004_permissions_table.sql`:
36 `platform.*` keys and 29 organization keys.

A key grants exactly one action: reading and changing a resource are separate keys,
so a role can be given one without the other. A few pairs count as one action and
share a key: deciding a request (approve and reject, accept and decline), managing an
invitation (send, resend, revoke) and entering winners (enter, remove).

Keys are named `<resource>.<action>`, with a `platform.` prefix for the global ones.
There is no master key: a platform admin can do everything because their role holds
every `platform.*` key, not because one key implies the rest.

**Checked in** says where each key is enforced:

- A **read** is enforced by RLS: the table's read policy calls `has_global_permission`
  or `has_org_permission` with the key.
- A **write** is checked by the server-only function that takes the acting user
  (`assert_global_permission` / `assert_org_permission`), or by the API route when no
  such function does the write. For example, when the function is shared with a cron
  or a webhook, it takes no actor.
- *Not built yet* means no feature does it today; the key exists so the role mapping
  is ready when one does.

---

## 4. Role → permission matrix

Seeded by `supabase/migrations/0006_role_permissions_table.sql`.

### 4.1 Platform (`platform_admin`)

`platform_admin` holds every key in this table. It holds no organization key: an
admin reads across organizations through the `platform.*` read policies, never
through an organization role.

| Resource | Operation | Key | Checked in |
|---|---|---|---|
| Accounts and player details | read | `platform.user.read` | RLS |
| Organizations and their staff | read | `platform.organization.read` | RLS |
| Any tournament, incl. drafts | read | `platform.tournament.read` | RLS |
| Organizer applications and documents | read | `platform.org_application.read` | RLS |
| | approve / reject, and decide the pricing plan on approval | `platform.org_application.review` | `review_organization_application` |
| Organization pricing plans | read | `platform.org_pricing_plan.read` | RLS |
| | change after approval | `platform.org_pricing_plan.update` | `set_organization_pricing_plan` |
| OKU verifications (card images) | read | `platform.oku.read` | RLS |
| | approve / reject | `platform.oku.review` | route `PATCH /api/v1/admin/oku/[playerId]` |
| Profile claim requests | read | `platform.profile_claim.read` | RLS |
| | approve / reject | `platform.profile_claim.review` | `approve_profile_claim`, `reject_profile_claim` |
| Tournament cancellation requests | read | `platform.tournament_cancellation.read` | RLS |
| | approve / reject | `platform.tournament_cancellation.review` | `review_tournament_cancellation` |
| Tournament reschedule requests | read | `platform.tournament_reschedule.read` | RLS |
| | approve / reject | `platform.tournament_reschedule.review` | `review_tournament_reschedule` |
| Org bank accounts | read | `platform.bank_account.read` | RLS |
| | approve a name mismatch | `platform.bank_account.review` | `review_bank_account_name` |
| | retry CHIP registration | `platform.bank_account.register` | route `POST /api/v1/admin/bank-accounts/[id]/register`; `settle_bank_account_verification` also settles the CHIP webhook, so it takes no actor |
| Payments, checkout attempts, ledger | read | `platform.payment.read` | RLS |
| Payouts | read | `platform.payout.read` | RLS |
| | approve / reject an early payout | `platform.payout.review` | `review_payout_request` |
| | queue (`queue_payout`) | `platform.payout.queue` | `queue_payout` |
| | send | `platform.payout.send` | route `POST /api/v1/admin/payouts/[id]/send`; `claim_payout_send` also serves the payout cron, so it takes no actor |
| | record an adjustment | `platform.payout.adjust` | `record_payout_adjustment` |
| Refunds | read | `platform.refund.read` | RLS |
| | refund part of a fee | `platform.refund.create` | `refund_part_of_fee` |
| | re-fire | `platform.refund.refire` | route `POST /api/v1/admin/refunds/[id]/refire`; `claim_refund_fire` also serves the refund cron, so it takes no actor |
| Chargebacks | read | `platform.chargeback.read` | RLS |
| | close as lost | `platform.chargeback.close` | `close_chargeback` |
| Commission schedule | read | `platform.commission.read` | RLS |
| | schedule a change | `platform.commission.schedule` | `schedule_commission_change` |
| | cancel a change | `platform.commission.cancel` | `cancel_commission_change` |
| Audit logs (all) | read | `platform.audit_log.read` | RLS |
| Platform roles | read | `platform.role.read` | RLS |
| | grant | `platform.role.grant` | not built yet (granted by hand in SQL) |
| | revoke | `platform.role.revoke` | not built yet (revoked by hand in SQL) |
| Bug reports | read | `platform.bug_report.read` | RLS |

### 4.2 Organization (`owner`, `admin`)

| Resource | Operation | Key | owner | admin | Checked in |
|---|---|---|:-:|:-:|---|
| Organization profile | update | `org.update` | ✅ | — | route `PATCH /api/v1/organizations/[orgId]`; RLS for the logo upload |
| Organizer agreement | accept | `org.agreement.accept` | ✅ | — | route `POST /api/v1/organizations/[orgId]/agreement` |
| Ownership | transfer | `org.ownership.transfer` | ✅ | — | not built yet |
| Pricing plan | read | `pricing_plan.read` | ✅ | ✅ | RLS |
| Org documents | read | `org.document.read` | ✅ | — | RLS |
| Org audit log | read | `org.audit_log.read` | ✅ | — | RLS |
| Staff | invite, resend, revoke invitation | `staff.invite` | ✅ | ✅ | `create_organization_invitation`, `revoke_organization_invitation` |
| | change role | `staff.role.update` | ✅ | — | route `PATCH /api/v1/organizations/[orgId]/members/[id]` |
| | remove | `staff.remove` | ✅ | — | route `DELETE /api/v1/organizations/[orgId]/members/[id]` |
| Bank account | read | `bank_account.read` | ✅ | — | RLS |
| | replace | `bank_account.replace` | ✅ | — | `set_organization_bank_account` |
| Tournaments | read, incl. drafts | `tournament.read` | ✅ | ✅ | RLS |
| | create a draft | `tournament.create` | ✅ | ✅ | route `POST /api/v1/organizations/[orgId]/tournaments` |
| | delete a draft | `tournament.delete` | ✅ | ✅ | not built yet |
| | edit details and schedule | `tournament.update` | ✅ | ✅ | route `PATCH /api/v1/organizations/[orgId]/tournaments/[id]` |
| | publish | `tournament.publish` | ✅ | ✅ | route `POST /api/v1/organizations/[orgId]/tournaments/[id]/publish` |
| | close registration | `tournament.registration.close` | ✅ | ✅ | route `POST /api/v1/organizations/[orgId]/tournaments/[id]/close-registration` |
| | request reschedule | `tournament.reschedule` | ✅ | ✅ | route `POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule` |
| | request cancellation | `tournament.cancel` | ✅ | — | route `POST /api/v1/organizations/[orgId]/tournaments/[id]/cancel` |
| Registrations | read | `registration.read` | ✅ | ✅ | RLS |
| | export participants | `registration.export` | ✅ | ✅ | route `GET /api/v1/organizations/[orgId]/tournaments/[id]/participants/export` |
| Payments, checkout attempts, ledger | read | `payment.read` | ✅ | ✅ | RLS |
| Chargebacks | read | `chargeback.read` | ✅ | ✅ | RLS |
| Refunds | read | `refund.read` | ✅ | ✅ | RLS |
| Payouts | read | `payout.read` | ✅ | ✅ | RLS |
| | request an early payout | `payout.request` | ✅ | — | `request_early_payout` |
| Payout beneficiary | nominate | `payout.beneficiary.nominate` | ✅ | — | `nominate_payout_beneficiary` |
| | accept / decline a nomination | `payout.beneficiary.respond` | ✅ | — | `accept_payout_nomination`, `decline_payout_nomination` |
| Winners | enter / remove | `winner.update` | ✅ | ✅ | `record_tournament_winner`, `remove_tournament_winner` |

**Reading the matrix:**

- **`owner`** holds every organization key — full control of its organization.
- **`admin`** runs tournaments: it reads, creates, edits, publishes, closes
  registration and asks to reschedule them, deletes drafts, enters winners, reads
  registrations, payments, chargebacks, refunds and payouts, exports the roster and
  invites staff. It cannot:
  - edit the organization profile, accept the organizer agreement, read the org's
    documents or audit log;
  - change a staff member's role or remove one;
  - read or replace the bank account, request an early payout, or nominate or answer
    a payout beneficiary;
  - ask to cancel a tournament.

**Why the bank account keys are separate from `org.update`.** Being able to point the
organization's payouts at a different account is a materially different power from
editing its profile, and payout redirection is the fraud this whole area defends
against. Folding them together would mean any future role granted profile editing
silently inherits it. The RLS policy on `organization_bank_accounts` checks
`bank_account.read`, `set_organization_bank_account` checks `bank_account.replace`,
and there is deliberately **no general staff SELECT** on that table.

---

## 5. How a check is evaluated

### 5.1 The DB functions (`0013_user_global_roles_functions.sql`, `0105_organization_staff_functions.sql`)

```
has_global_permission(permission_key)
  → has_global_permission_for_user((SELECT auth.uid()), permission_key)
  → EXISTS user_global_roles → role_permissions → permissions WHERE key = permission_key
has_org_permission(org_id, permission_key)
  → has_org_permission_for_user((SELECT auth.uid()), org_id, permission_key)
  → EXISTS organization_staff (in that org) → role_permissions → permissions WHERE key = permission_key
```

All are `SECURITY DEFINER STABLE`, so they can be called from RLS without
recursion. The supporting helper `is_org_member(org_id)` (membership of any role)
breaks RLS recursion.

**The client-callable helpers check the caller only (#952).**
`has_global_permission`, `has_org_permission` and `is_org_member` have to be
executable by `anon` and `authenticated`, because RLS policies call them, so they
take no user id: they always check `(SELECT auth.uid())`. A server function that checks
a user it was given (`p_user_id`, `p_admin_id`, `p_invited_by`) calls
`has_global_permission_for_user` / `has_org_permission_for_user` instead, which
only `service_role` can execute. `supabase/tests/function_privileges.sql` P6
fails if a client-callable function takes a user id.

**A server function checks the user it acts for (#1002).** A server-only function
that takes the acting user's id checks that user's permission itself, with the
permission its route checks, instead of trusting the route to have done it:
`assert_global_permission(user, key)` in every admin function (the `review_*`
functions, `close_chargeback`, the commission changes, `set_organization_pricing_plan`,
`record_payout_adjustment`, `queue_payout`), and `assert_org_permission(user, org,
key)` in the organization ones (`set_organization_bank_account`, the winner
functions, `request_early_payout`, the payout nominations and the invitations). Each
passes the key its row of the matrix names. Both raise
42501. A system caller (the payout sweep) passes no actor, and `queue_payout`
checks its actor only when one is given. So the route's check and the
function's check are two layers, and a route that forgets one still can't act
for a user without the permission.

Every function in `public` pins `search_path` (P5), and SECURITY DEFINER trigger
functions aren't executable by the client roles. A trigger function deferred to
commit must be SECURITY DEFINER (P7), because it runs as whichever role commits.
`pg_graphql` is dropped: the API
is PostgREST only.

### 5.2 Two enforcement layers

1. **Row-Level Security** — the database itself, for **reads only**. Policies call
   `has_org_permission` / `has_global_permission` with the resource's read key. Each
   table a platform admin can see has a "Platform admins can view …" `FOR SELECT`
   policy keyed on that table's `platform.*.read` key. Example: a published
   tournament is publicly selectable, but drafts are visible only to staff with
   `tournament.read`. Clients can't write to any table at all (see "Clients can't
   write to tables" below).
2. **App layer (`src/services/supabase/permission.ts`)** — `hasOrgPermission`,
   `hasGlobalPermission`, and their `require*` throwing variants wrap the same RPCs
   for use in API routes and server components, called with the session client so
   they check the signed-in user. Every route and page names a key, never a role:
   - each `/admin/*` page checks the read key of what it lists (`/admin/payouts`
     checks `platform.payout.read`), and each admin API verb checks the key of its
     action (`POST .../payouts/[id]/send` checks `platform.payout.send`);
   - the admin dashboard shows users, organizations, tournaments, revenue and stuck
     refunds, so it needs `platform.user.read`, `platform.organization.read`,
     `platform.tournament.read`, `platform.payment.read`, `platform.payout.read` and
     `platform.refund.read`;
   - organization routes check the key in the matrix's **Checked in** column:
     `authorizeOrgPermission` for one key, and `authorizeTournamentManager`
     (`tournaments/[id]/_lib/authorize.ts`) for the tournament actions, which takes
     the key from its caller (`tournament.cancel`, `tournament.registration.close`,
     `tournament.reschedule`, `registration.export`);
   - pages hide what the user can't do by the same key: the members page shows
     the invite form and pending invitations to `staff.invite` holders and
     **Remove** to `staff.remove` holders, and the tournament page offers
     **Request cancellation** only to `tournament.cancel` holders.

Role names are for display and for choosing who gets an email (`owner` and `admin`
are told about bank account, cancellation and reschedule changes), never for an
access check.

Platform admin emails go to the holders of the read key of what the email is about
(`loadPlatformAdminRecipients`): chargebacks to `platform.chargeback.read`, payout
and send-balance alerts to `platform.payout.read`, duplicate and late payments to
`platform.payment.read`, out-of-band refunds to `platform.refund.read`.

## Whose id is being checked (#501, #1000)

There are two kinds of id, and every helper says which it takes:

- An **account** is a `users` row. `users.id` *is* the Supabase Auth id
  (`auth.users.id`, foreign key, `ON DELETE CASCADE`), so the JWT `sub` names
  the account directly. Roles, memberships, payers, guardians and every `*_by`
  column hold account ids.
- A **player** is a `players` row with its own random id.
  `players.user_id` is the account that signs in as that player, NULL
  for a dependent who has no login. Registrations, winners, consents and OKU
  cards hold player ids. A player who
  signs up gets a fresh id too, so a user id is never mistaken for a player
  id.

The helpers:

- **`(SELECT auth.uid())`** is the caller's account id, since `users.id` is the
  Auth id. Policies and helpers wrap it in a sub-select so Postgres evaluates
  it once per statement rather than once per row. It is NULL for an
  unauthenticated session, which makes every comparison fail closed, and an
  Auth id with no `users` row matches nothing. `app_user_id()` is gone (#1076).
  The app-side twin is `lookupAppUserId` (`src/services/supabase/identity.ts`).
- **`app_player_id()`** is the caller's own player id. The app-side twins are
  `lookupAppPlayerId` and the request-cached `getAppPlayerId()`
  (`src/services/supabase/permission.ts`).
- **`can_act_for(p_player_id)`** answers "may the caller act on this player's
  behalf": the player is the caller's own, or the caller holds an `active`
  guardianship of them (#707). A dependent has at most one active
  guardianship (`uq_guardianships_one_active`, #1087), whichever way it was
  made. A revoked or claimed guardianship stops counting at once, and a
  dependent never gains access to their guardian. Used by the `players`,
  `player_details`, `terms_acceptances`, `oku_verifications`,
  `sensitive_data_consents`, `registrations`, `payments` and `refunds` read
  policies, and by the avatar and OKU card
  storage policies on `players/<player id>/`. A guardian on an active
  guardianship can't set their account's `deleted_at`
  (`GUARDIAN_HAS_DEPENDENTS`).
  `supabase/tests/guardian_access.sql` covers it.
- **An identity document is readable by whoever can act for the player**, and by
  platform admins, like the rest of `player_details`. The API returns only its
  type and last 4 characters, never `id_hash` (#1037). Organizers don't
  get any of it. Whether a document is already in use is checked with the service
  role, and the answer never says whose it is.

> ⚠️ **Four policy groups deliberately do NOT use `can_act_for()`** and must not
> start: `users`, `user_global_roles`, `organization_staff`, and the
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
policies in the `*_storage.sql` migrations.

- `0001_privileges.sql` revokes the privileges on every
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
the old `app_user_id()` was `STABLE` (resolved against the pre-update snapshot), so that
check only ever pinned `id`. Every other column was writable through PostgREST
by anyone holding that user's JWT, including the verification flag
(self-verify, skipping the emailed code).

With no client write privilege on any table (#951), nothing a session sends
can change `users.id`, `users.verified_at` or `players.user_id`, the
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
| `admin` | Granted via the org's member-invite flow (`POST .../members/invite`) — needs `staff.invite`. It creates an invitation, not a membership: the invitee gets the role only by accepting it, signed in as the invited address, within 30 days (#121). Role changes go through `PATCH .../members/[id]` (needs `staff.role.update`), removals through `DELETE` (needs `staff.remove`). |

Constraints worth knowing: you cannot change or remove **yourself**, and `owner`
is **not assignable** through the members UI (it's set only by the approval RPC).

The database holds one of these rules itself (#960). The other, that a staff
row or invitation carries only an `organization`-scope role, is now the
routes' job: the `role_scope` columns went with #1099, and the routes that add
staff or send invitations offer organization roles only.

- An organization with staff has exactly one owner. The deferred constraint
  trigger `trg_organization_staff_single_owner` checks at commit, so a transfer can swap two
  roles in one transaction. It refuses removing or demoting the last owner
  (`ORG_OWNER_REQUIRED`, which `PATCH`/`DELETE .../members/[id]` answer with
  409) and adding a second one (`ORG_SINGLE_OWNER`). Deleting the owner's
  account is refused the same way while other members remain, until ownership
  has moved (#959).

---

## 7. Notes, nuances & gaps

- **No master key.** `platform_admin` holds every `platform.*` key as rows in
  `role_permissions`. Adding a table means adding its `platform.<resource>.read` key,
  granting it, and writing the table's admin SELECT policy; there is no automatic
  inheritance.
- **One global role only.** The keys are fine-grained so that a narrower platform
  role (support, finance) can be added as data later
  ([ADR 0037](../adr/0037-granular-roles-and-tournament-staff.md)); today
  `platform_admin` holds them all.
- **Not built yet:** `org.ownership.transfer`, `tournament.delete` (deleting a
  draft), `platform.role.grant` and
  `platform.role.revoke` (granted and revoked by hand in SQL).
- **The platform prize pool has no keys.** Organizers pay their winners, so the
  revised schema has no prize-award, prize-funding or funder-contact tables, and
  their routes and pages are gone.
- **`refund.read` only decides what the manage page shows.** It gates the refund RLS
  policies, and the manage page checks it before listing a tournament's refunds
  (#511). The paths that move money back are authorised as platform actions and run
  through the service role.
- **`payouts` has no client write path.** `payout.request` is checked by
  `request_early_payout`, not by an RLS INSERT policy: a policy can't check the row's
  columns, so it would let an owner insert an already-approved payout. Sending the
  money needs `platform.payout.send`, or is done by the payout cron with no actor.
- **Roles are fixed data.** The three roles and 65 permissions are seeded, not
  user-editable; changing them means a migration, not a UI action.
