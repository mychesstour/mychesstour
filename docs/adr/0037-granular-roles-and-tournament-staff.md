# 0037. Granular roles, least privilege and tournament staff

- Status: Proposed
- Date: 2026-12-16
- Issue: —
- Update (2026-12-22): `platform.dashboard.read` is dropped from the platform
  matrix. Every platform role held it, and the dashboard's totals (users,
  organizations, tournaments, registrations, revenue, stuck refunds) would
  have shown money figures to a role without `platform.payment.read` or
  `platform.refund.read`. Each dashboard card checks its own resource's read
  key instead, and `/admin` opens for anyone holding a `platform.*` key.
- Update (2026-12-22): #1072 rebuilds the migrations on the revised schema.
  `member` is gone, leaving `platform_admin`, `owner` and `admin`
  (`0002_roles_table.sql`). The policy called a security bug below is not
  carried over: `players` is public by design and `player_details` has no
  organization-member read.
- Update (2026-12-22): the platform prize pool is dropped with the revised
  schema (organizers pay their winners), and its code with it. The prize
  award, prize return, prize funding and funder contact rows of the matrices
  below have nothing left to guard.
- Update (2026-12-22): #1099 renames `organization_memberships` to
  `organization_staff` (`joined_at`, no `role_scope`), so the database no
  longer refuses a global role on a staff row or invitation; the routes offer
  organization roles only. Approving an application
  (`review_organization_application`) takes `p_sports_body_verified`: the
  first `organization_pricing_plans` row is `sports_body` only when the
  applicant chose that entity type and the reviewer ticked it.

## Context

Today there are 4 roles and 13 permission keys (`007_rbac.sql`,
[roles-and-permissions.md](../wiki/roles-and-permissions.md)):

- `platform_admin` is all-or-nothing. Every `/admin` page, every
  `/api/v1/admin` route and 26 "Platform admins can view …" RLS policies check
  one key, `platform.manage`. Someone who only reviews OKU cards can also send
  payouts and change the commission schedule.
- Coarse org keys cover unrelated operations. `org.manage` covers the profile,
  member roles, the organizer agreement, org documents and the org audit log.
  `payout.request` covers early payouts, beneficiary nominations, sponsor
  funding links and prize awards. `tournament.edit` covers details, schedule,
  winners and funder contacts.
- Some routes check role names instead of keys. Create, publish and edit
  tournament, plus `authorizeTournamentManager` (cancel, close registration,
  reschedule, participant export), compare `roles.name IN ('owner','admin')`.
  `tournament.delete` is checked nowhere, so an org admin can cancel through
  the API.
- `member` reads every participant's personal data (`registration.view`) and
  every sponsor's contact email (`prize_funder_contacts` RLS uses
  `tournament.view`).
- There is no tournament-scoped role. An arbiter or registration-desk helper
  has to be made an org member, which shows them every tournament in the org.

**Security bug found while writing this.** The policy "Org members can view
player profiles" (`004_rls.sql:144`) is
`EXISTS (SELECT 1 FROM organization_memberships WHERE user_id = app_user_id())`.
It has no join to the tournament or the organization. Any user who belongs to
**any** organization can read **every** `player_profiles` row through
PostgREST with their own session: name, `contact_email`, `date_of_birth`,
gender and chess ids. Fix it separately from this ADR: scope it to players
registered in a tournament the caller holds `registration.read` on.

## Decision

### Model

Roles and permissions stay **data-driven**: `roles`, `permissions` and
`role_permissions`. A role is a row, not a `CHECK` list, so changing a role's
powers means changing mappings, not code. The draft tables are adapted to the
schema's rules:

| Draft | Adopted |
|---|---|
| `platform_user_roles.role TEXT CHECK (...)` | Keep `user_global_roles (user_id, role_id)`. |
| `organization_members` with `id`, `role TEXT`, `status ('invited','active','suspended')` | `organization_members (organization_id, user_id, role_id, created_at)`, PK `(organization_id, user_id)`. No status: a row exists only once an invitation is accepted, and removing a member deletes the row (the audit trail keeps it). Suspension can come later. |
| `tournament_staff` with `id`, `role TEXT`, FK to `auth.users` | `tournament_staff (tournament_id, user_id, role_id, assigned_by, created_at)`, PK `(tournament_id, user_id, role_id)`. `user_id` and `assigned_by` reference `users(id)`, as every role and actor column does (#1000). |
| — | Add `'tournament'` to the `role_scope` enum. |

A person may hold several staff roles on one tournament, as the draft's
`UNIQUE (tournament_id, user_id, role)` allows.

### Checks

- **Scope comes from the permission key, not a column.** Global roles map
  only to `platform.*` keys and scoped roles never do. `has_global_permission`
  reads only `user_global_roles` and `has_org_permission` only memberships, so
  a global role stored in a membership (or the reverse) grants nothing. This
  replaces the #960 `role_scope` columns. A `supabase/tests` check fails if
  `role_permissions` mixes the two, and the role pickers in code offer only
  the assignment's own scope.
- New `has_tournament_permission(p_tournament_id, p_key)`, plus
  `has_tournament_permission_for_user` and `assert_tournament_permission`. It
  is true when the caller holds the key **in the tournament's organization**
  (org roles apply to all the org's tournaments) **or** through a
  `tournament_staff` role on that tournament.
- Platform keys are prefixed `platform.`. Each "Platform admins can view X"
  policy is re-keyed to the matching `platform.<resource>.read` key, so finance
  staff never see OKU cards and support staff never see bank details.
- No route compares role names. Every check names a key.
- Keys are `<resource>.<action>`. A key exists only for an operation the code
  performs today. Future features (check-in, pairings, results) add their
  keys when they ship.

### Invitations: one table for both scopes

Organization members and external tournament staff both join by emailed
invitation, so `organization_invitations` becomes a general `invitations`
table with the same token, expiry, resend and accept/decline rules:

| column | type | notes |
|---|---|---|
| `id` | `uuid` | default `gen_random_uuid()` |
| `target_scope` | `role_scope` | `organization` or `tournament`; `CHECK (target_scope <> 'global')` |
| `organization_id` | `uuid` | FK `organizations(id)` on delete cascade; set only for an organization invitation |
| `tournament_id` | `uuid` | FK `tournaments(id)` on delete cascade; set only for a tournament invitation |
| `role_id` | `smallint` | FK `roles(id)` on delete restrict; `accept_invitation` refuses a role whose scope isn't `target_scope` |
| `email` | `varchar(255)` | lower-cased; matched through `canonical_email()` |
| `token_hash` | `char(64)` | unique; SHA-256 of the emailed token |
| `status` | `invitation_status` | `pending`, `accepted`, `declined`, `revoked` |
| `invited_by`, `responded_by` | `uuid` | FK `users(id)` on delete set null |
| `created_at`, `last_sent_at`, `expires_at`, `responded_at` | `timestamptz` | as today |

- `CHECK` that exactly the target's id column is set:
  `(target_scope = 'organization') = (organization_id IS NOT NULL)` and
  `(target_scope = 'tournament') = (tournament_id IS NOT NULL)`. Real FKs
  per target, not a polymorphic `target_id`, so cascades and joins work.
- At most one pending invitation per organization and mailbox, and per
  tournament, mailbox and role (staff may hold several roles). Two partial
  unique indexes.
- `accept_invitation(token)` checks the token, the expiry and the signed-in
  mailbox, then inserts the `organization_memberships` row (`active`) or the
  `tournament_staff` row, in one transaction.
- Sending needs `member.invite` in the organization, or
  `tournament.staff.manage` through `has_tournament_permission`. `owner` is
  never assignable by invitation (as today).
- `helper_invitations` (guardian helpers, #719) stays separate. It grants no
  role.

The invitations stay in Postgres, not Redis with a TTL:

- Accepting must check the token and insert the membership atomically.
- Expiry is already a timestamp that every function refuses from that
  instant, so no job is needed.
- The table keeps who invited, who responded and the outcome, and the audit
  trail keeps it for a year.
- An invitation grants access, so it must survive a cache flush or outage.

### Platform matrix (`user_global_roles`)

| Resource | Operation | Key | admin | support | finance | Today |
|---|---|---|:-:|:-:|:-:|---|
| Admin dashboard | read | `platform.dashboard.read` | ✅ | ✅ | ✅ | `platform.manage` |
| Any tournament, incl. drafts | read | `platform.tournament.read` | ✅ | ✅ | ✅ | `platform.manage` |
| Organizer applications and documents | read | `platform.org_application.read` | ✅ | ✅ | — | `platform.manage` |
| | approve / reject | `platform.org_application.review` | ✅ | ✅ | — | `platform.manage` |
| OKU verifications (card images) | read | `platform.oku.read` | ✅ | ✅ | — | `platform.manage` |
| | approve / reject | `platform.oku.review` | ✅ | ✅ | — | `platform.manage` |
| Tournament cancellation requests | approve / reject | `platform.tournament_cancellation.review` | ✅ | ✅ | — | `platform.manage` |
| Tournament reschedule requests | approve / reject | `platform.tournament_reschedule.review` | ✅ | ✅ | — | `platform.manage` |
| Org bank accounts | read | `platform.bank_account.read` | ✅ | — | ✅ | `platform.manage` |
| | approve a name mismatch | `platform.bank_account.review` | ✅ | — | ✅ | `platform.manage` |
| | retry CHIP registration | `platform.bank_account.register` | ✅ | — | ✅ | `platform.manage` |
| Payouts | read | `platform.payout.read` | ✅ | — | ✅ | `platform.manage` |
| | approve / reject (early payout) | `platform.payout.review` | ✅ | — | ✅ | `platform.manage` |
| | queue (`queue_payout`), send | `platform.payout.send` | ✅ | — | ✅ | `platform.manage` |
| | record an adjustment | `platform.payout.adjust` | ✅ | — | ✅ | `platform.manage` |
| Prize awards | read, approve / reject | `platform.prize_award.review` | ✅ | — | ✅ | `platform.manage` |
| | send | `platform.prize_award.send` | ✅ | — | ✅ | `platform.manage` |
| Prize returns | read, record, re-fire | `platform.prize_return.manage` | ✅ | — | ✅ | `platform.manage` |
| Refunds | read, re-fire | `platform.refund.manage` | ✅ | — | ✅ | `platform.manage` |
| Chargebacks | close as lost | `platform.chargeback.close` | ✅ | — | ✅ | `platform.manage` |
| Commission schedule | schedule / cancel a change | `platform.commission.manage` | ✅ | — | — | `platform.manage` |
| Audit logs (all) | read | `platform.audit_log.read` | ✅ | — | — | `platform.manage` |
| Platform roles | grant / revoke | `platform.role.manage` | ✅ | — | — | manual SQL |

### Organization matrix (`organization_memberships`)

Any **active** member can read the organization itself, its dashboard and its
member list.

| Resource | Operation | Key | owner | admin | manager | member | Today |
|---|---|---|:-:|:-:|:-:|:-:|---|
| Organization profile | update | `org.update` | ✅ | — | — | — | `org.manage` |
| Organizer agreement | accept | `org.agreement.accept` | ✅ | — | — | — | `org.manage` |
| Org documents | read | `org.document.read` | ✅ | — | — | — | `org.manage` |
| Org audit log | read | `org.audit_log.read` | ✅ | — | — | — | `org.manage` |
| Members | invite, resend, revoke invitation | `member.invite` | ✅ | ✅ | — | — | `org.invite` |
| | change role, transfer ownership | `member.role.update` | ✅ | — | — | — | `org.manage` |
| | remove | `member.remove` | ✅ | — | — | — | `org.manage` |
| Bank account | read / replace | `bank_account.manage` | ✅ | — | — | — | same |
| Tournaments | read, incl. drafts | `tournament.read` | ✅ | ✅ | ✅ | ✅ | `tournament.view` |
| | create a draft | `tournament.create` | ✅ | ✅ | ✅ | — | role name O/A |
| | edit details and schedule | `tournament.update` | ✅ | ✅ | ✅ | — | role name O/A, `tournament.edit` |
| | publish | `tournament.publish` | ✅ | ✅ | ✅ | — | role name O/A |
| | close registration | `tournament.registration.close` | ✅ | ✅ | ✅ | — | role name O/A |
| | request reschedule | `tournament.reschedule` | ✅ | ✅ | — | — | role name O/A |
| | request cancellation | `tournament.cancel` | ✅ | — | — | — | role name O/A (intended: `tournament.delete`, owner) |
| Tournament staff | assign / remove | `tournament.staff.manage` | ✅ | ✅ | ✅ | — | new |
| Registrations (participants) | read | `registration.read` | ✅ | ✅ | ✅ | — | `registration.view`, incl. member |
| | export CSV | `registration.export` | ✅ | ✅ | ✅ | — | role name O/A |
| Payments, checkout attempts | read | `payment.read` | ✅ | ✅ | — | — | `payment.view` |
| Refunds | read | `refund.read` | ✅ | ✅ | — | — | `refund.manage` |
| Payouts | read | `payout.read` | ✅ | ✅ | — | — | `payout.view` |
| | request early payout; nominate, accept, decline a beneficiary | `payout.request` | ✅ | — | — | — | same |
| Prize funding | read | `prize_funding.read` | ✅ | ✅ | — | — | `payout.view` |
| | create a sponsor funding link | `prize_funding.create` | ✅ | — | — | — | `payout.request` |
| Prize funder contacts | read / update | `prize_funder_contact.manage` | ✅ | ✅ | — | — | `tournament.view` / `tournament.edit` |
| Winners | read | `winner.read` | ✅ | ✅ | ✅ | ✅ | `tournament.view` |
| | enter / remove | `winner.update` | ✅ | ✅ | ✅ | — | `tournament.edit` |
| Prize awards | read | `prize_award.read` | ✅ | ✅ | — | — | `payout.view` |
| | enter / withdraw | `prize_award.manage` | ✅ | — | — | — | `payout.request` |

Each role's job:

- **owner**: legal and money. Agreement, bank account, money out, cancelling
  an event, member roles.
- **admin**: runs the org day to day and sees the money, but can't move it.
- **manager** (new): runs tournaments. No member admin, no money.
- **member**: sees the org's tournaments and results, not people's data.

### Tournament matrix (`tournament_staff`)

Only these keys can be granted at tournament scope. Publish, cancel,
reschedule, staff management, members, bank account, payouts, prize awards and
`org.*` stay org-level.

| Resource | Operation | Key | director | chief_arbiter | arbiter | registration | finance | check_in |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|
| The tournament, incl. draft | read | `tournament.read` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| | edit details and schedule | `tournament.update` | ✅ | — | — | — | — | — |
| | close registration | `tournament.registration.close` | ✅ | — | — | ✅ | — | — |
| Registrations | read | `registration.read` | ✅ | ✅ | ✅ | ✅ | — | ✅ |
| | export CSV | `registration.export` | ✅ | — | — | ✅ | — | — |
| Payments | read | `payment.read` | — | — | — | — | ✅ | — |
| Refunds | read | `refund.read` | — | — | — | — | ✅ | — |
| Prize funding | read | `prize_funding.read` | ✅ | — | — | — | ✅ | — |
| Winners | read | `winner.read` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| | enter / remove | `winner.update` | ✅ | ✅ | — | — | — | — |

`arbiter` and `check_in` are read-only until check-in, pairing and result
entry exist. Those features add `checkin.update`, `pairing.update` and
`result.update`, granted to the matching roles.

### Least-privilege changes from today

1. `member` loses `registration.read`: participants' personal data.
2. `member` loses read on sponsor contacts.
3. Org `admin` can no longer request a cancellation (`tournament.cancel` is
   owner-only, as `tournament.delete` intended).
4. `platform_admin` becomes three roles. Support has no money keys, finance no
   identity or health data, and only admin holds commission, audit and role
   grants.
5. `org.manage`, `payout.request`, `tournament.edit` and `payout.view` split
   into one key per operation. Today's holders keep the same powers, except
   items 1–3.

### Decided

- **External staff are allowed.** A tournament staff member need not belong
  to the organization (a hired arbiter). Assignment is an emailed invitation,
  as for `organization_invitations` (token hash, expiry, accepted only by the
  signed-in invited address). Staff see only their own tournament.
- **One person may review and send a payout.** `platform.payout.review` and
  `platform.payout.send` stay separate keys, so a four-eyes rule (reviewer ≠
  sender) can be added later in `queue_payout` / the send route without
  re-seeding roles.

### Open question

- **Director scope.** Should a director also publish, reschedule or manage the
  other staff of their own tournament?

### Phasing

Phase 1 is the platform keys and the organization matrix. On the platform
side only the permissions are split: `platform_admin` keeps its name and
holds every `platform.*` key. The `support` and `finance` columns above are
the target for when the team grows, added then as `role_permissions` rows.
On the organization side the keys are split and the least-privilege changes
apply, but the `manager` role waits too: phase 1 keeps `owner`, `admin` and
`member`. The tournament matrix,
`tournament_staff`, `has_tournament_permission`, `tournament.staff.manage` and
the merged `invitations` table come later, when external staff or on-the-day
features (check-in, pairings, results) need them. Until then org roles cover
the whole tournament lifecycle, and `organization_invitations` stays.

## Consequences

- One migration re-seeds `roles`, `permissions` and `role_permissions`, maps
  existing holders (`platform_admin` → `admin`, org roles unchanged) and
  re-keys every policy and `assert_*` call. Pre-launch, so no compatibility
  shims.
- Routes stop comparing role names. `authorizeTournamentManager` and the
  inline checks become `assert_tournament_permission` / `requireOrgPermission`
  with the key from the matrix.
- Adding a table means choosing its read keys in all three scopes, not just
  adding a "Platform admins can view" policy.
- `supabase/tests` needs a matrix test: for each role, each key it should and
  should not hold.
