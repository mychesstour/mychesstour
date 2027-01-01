# Database schema

The `public` schema that `supabase/migrations/` creates. It was designed in the #861 schema review and built one table at a time in #1072.

- **Required / optional** is the column's `NOT NULL`. A column a draft leaves empty is optional here even when publishing needs it; the table's CHECK constraints say when.
- **Constraints** are the ones Postgres enforces on the table: primary and foreign keys, unique constraints and unique indexes, CHECKs, and constraint triggers. Rules enforced by ordinary triggers and functions (the `_functions` and `_triggers` files) and by RLS (the `_rls` files) aren't listed.
- **Constraint names** follow one pattern, `<prefix>_<table>_<rule>`, with the table's full name: `uq_` for unique constraints and unique indexes, `chk_` for CHECKs, `trg_` for constraint triggers, and `idx_` for a non-unique index added for performance. Primary and foreign keys keep Postgres's default names (`<table>_pkey`, `<table>_<column>_fkey`).
- **Visibility** says who can read the column today, by the RLS policies in the `_rls` files and what public pages show:
  - `public`: anyone. Either the table's RLS lets anyone read the row (approved organizations, published tournaments and their schedules, ratings; roles and permissions need a sign-in), or a public page shows the value (participant lists, winners, player profiles).
  - `private`: only the person it's about, whoever acts for them, their organization's staff with the right permission, platform admins, or the server.
  - `leaked`: should be private but is readable more widely today; the cell says by whom. A new table that has no policies yet is marked by its intended visibility.
- Enum types are listed [at the end](#enum-types). Views are under [Views](#views).
- The schema changes through migrations ([database-migrations.md](database-migrations.md)). A PR that changes a table updates this page to match.

## Contents

- **Accounts and roles:** [roles](#roles), [permissions](#permissions), [role_permissions](#role_permissions), [users](#users), [account_deletion_emails](#account_deletion_emails), [user_global_roles](#user_global_roles), [terms_acceptances](#terms_acceptances)
- **Players:** [players](#players), [mct_id_counters](#mct_id_counters), [player_details](#player_details), [player_national_rating_ids](#player_national_rating_ids), [oku_verifications](#oku_verifications), [fide_players](#fide_players), [fide_ratings](#fide_ratings), [national_players](#national_players), [national_ratings](#national_ratings), [guardianships](#guardianships), [guardianship_age_out_notices](#guardianship_age_out_notices), [account_handover](#account_handover), [profile_claim_requests](#profile_claim_requests), [helper_invitations](#helper_invitations), [sensitive_data_consents](#sensitive_data_consents)
- **Organizations:** [organizations](#organizations), [organizer_agreement_acceptances](#organizer_agreement_acceptances), [organization_applications](#organization_applications), [organization_pricing_plans](#organization_pricing_plans), [organization_bank_accounts](#organization_bank_accounts), [organization_documents](#organization_documents), [organization_staff](#organization_staff), [organization_invitations](#organization_invitations)
- **Tournaments:** [commission_rates](#commission_rates), [tournaments](#tournaments), [tournament_details](#tournament_details), [tournament_entry_fees](#tournament_entry_fees), [tournament_schedules](#tournament_schedules), [tournament_cancellation_requests](#tournament_cancellation_requests), [tournament_reschedule_requests](#tournament_reschedule_requests), [tournament_request_reminders](#tournament_request_reminders), [tournament_reschedule_responses](#tournament_reschedule_responses), [registrations](#registrations)
- **Money:** [checkout_attempts](#checkout_attempts), [payments](#payments), [refunds](#refunds), [checkout_refunds](#checkout_refunds), [refund_notices](#refund_notices), [early_payout_requests](#early_payout_requests), [payouts](#payouts), [send_budget_requests](#send_budget_requests), [chargebacks](#chargebacks), [ledger](#ledger), [pending_gateway_fees](#pending_gateway_fees)
- **Prizes:** [tournament_prize_categories](#tournament_prize_categories), [tournament_prizes](#tournament_prizes), [winner_entry_reminders](#winner_entry_reminders)
- **Operations:** [audit_logs](#audit_logs), [bug_reports](#bug_reports)
- **Migrating to this schema:** [indexes](#indexes), [functions](#functions), [triggers](#triggers), [RLS](#rls), [policies](#policies)

## Accounts and roles

### roles

Data-driven roles (platform admin, organization owner, …). Scope says whether a role is platform-wide or per organization.

| column  | data_type     | required / optional  | usage / purpose                                                                    | visibility |
| ------- | ------------- | -------------------- | ---------------------------------------------------------------------------------- | --- |
| `id`    | `smallint`    | generated (identity) | Role id (server-only identity).                                                    | public |
| `name`  | `varchar(50)` | required             | Role key: `platform_admin` (global), or `owner`, `admin` (organization). | public |
| `scope` | `role_scope`  | required             | `global` (platform-wide) or `organization` (per organization).                     | public |

Constraints on `roles`:

- Primary key: `(id)`
- Unique `(name)` (`uq_roles_name`)

### permissions

Permission keys that roles grant (e.g. `bank_account.read`, `platform.payout.send`). A key grants exactly one action: reading and changing a resource are separate keys, so a role can be given one without the other. Some pairs count as one action and share a key: deciding a request (approve and reject, accept and decline), managing an invitation (send, resend, revoke) and entering winners (enter, remove).

| column | data_type     | required / optional  | usage / purpose                              | visibility |
| ------ | ------------- | -------------------- | -------------------------------------------- | --- |
| `id`   | `smallint`    | generated (identity) | Permission id (server-only identity).        | public |
| `key`  | `varchar(50)` | required             | Permission key checked by RLS and functions. | public |

Constraints on `permissions`:

- Primary key: `(id)`
- Unique `(key)` (`uq_permissions_key`)

### role_permissions

Which permissions each role grants.

| column          | data_type  | required / optional | usage / purpose           | visibility |
| --------------- | ---------- | ------------------- | ------------------------- | --- |
| `role_id`       | `smallint` | required            | The role.                 | public |
| `permission_id` | `smallint` | required            | The permission it grants. | public |

Constraints on `role_permissions`:

- Primary key: `(role_id, permission_id)`
- Foreign key `permission_id` → `permissions(id)`, on delete cascade
- Foreign key `role_id` → `roles(id)`, on delete cascade

### Permission matrix (platform_admin)

**Checked in** says where each key is enforced. A read is enforced by RLS (see [Policies](#policies)). A write is checked by the server-only function that takes the acting user (`assert_global_permission` / `assert_org_permission`), or by the API route when no such function does the write, for example when the function is shared with a cron or a webhook and so takes no actor. *Not built yet* means no feature does it today.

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

### Permission matrix (organization)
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


### users

An account on the platform (#1000). The password lives in Supabase Auth; a person who plays is a `players` row. Which Terms the account holder accepted is in [terms_acceptances](#terms_acceptances).

| column              | data_type      | required / optional       | usage / purpose                                                                                           | visibility |
| ------------------- | -------------- | ------------------------- | --------------------------------------------------------------------------------------------------------- | --- |
| `id`                | `uuid`         | required                  | The Supabase Auth user id (`auth.users.id`); deleting the auth user deletes the row.                      | private |
| `email`             | `varchar(255)` | required                  | Sign-in and mail address, stored lower-cased.                                                             | private |
| `email_canonical`   | `varchar(255)` | generated                 | The mailbox the address reaches (lower-cased, `+tag` and Gmail dots dropped); unique across all accounts. | private |
| `locale`            | `app_locale`   | required, default `'en'`  | Language the person reads the site in; emails go out in it.                                               | private |
| `profile_claim_requested_at` | `timestamptz` | optional            | When they last asked to claim an old profile, whether or not one matched; cleared once a claim is reviewed (#1263). | private |
| `verified_at`       | `timestamptz`  | optional                  | When the email address was confirmed.                                                                     | private |
| `created_at`        | `timestamptz`  | required, default `now()` | When the account was created.                                                                             | private |
| `updated_at`        | `timestamptz`  | required, default `now()` | Last update.                                                                                              | private |
| `deleted_at`        | `timestamptz`  | optional                  | When the user asked to delete the account, which deactivates it; signing in before the purge clears it (#1051). The account is purged by the first two-weekly run after 30 days (#1050): hard-deleted, or closed for a payer with a `paid` checkout attempt (see below). | private |
| `closed_at`         | `timestamptz`  | optional                  | When the purge closed the account of someone who has paid. A closed account can't be brought back. | private |

Constraints on `users`:

- Primary key: `(id)`
- Foreign key `id` → `auth.users(id)`, on delete cascade
- Unique `(email)` (index `uq_users_email`)
- Unique `(email_canonical)` (index `uq_users_email_canonical`)
- A deactivated account (`deleted_at` set) keeps its address: its owner can sign in to bring it back (#1051), so nobody else signs up with that mailbox until the purge (#1050) deletes the account.
- `chk_users_email_lower`: `email = lower(email)`
- `chk_users_closed_is_deleted`: `closed_at` is only set with `deleted_at`
- Setting `deleted_at` ends the user's sessions (`auth.sessions`, trigger `start_account_deletion`, #1051).
- `deleted_at` can't be set while something is unsettled (`account_deletion_blocker`, trigger `start_account_deletion`, #1050): an active guardianship, an owned organization, a platform role, a payment under way, an unprocessed refund, or a confirmed entry in a published tournament that hasn't ended. It withdraws the user's applications for organizations never approved.
- Not a CHECK (it needs to read `guardianships`): `deleted_at` can't be set while the user is the guardian on an `active` guardianship (#1040); they revoke or hand over first. Enforced by a trigger.
- Setting `deleted_at` revokes, in the same transaction, every `active` guardianship where the user's player is the dependent: a helper's access ends when deletion starts, not 30 days later.
- **A payer's account is closed, not deleted, until their records' retention ends.** Transaction records are kept for 7 years from the latest paid attempt, and `checkout_attempts.payer_user_id` restricts the delete. `purge_account` (#1050) first sets `payer_user_id` NULL on the user's attempts where no money moved (`pending`, `failed`, or a free entry). An account left with no attempts is hard-deleted as usual. One with a `paid` attempt is closed instead: the player and everything else is deleted, as for any account, and the row stays with `closed_at` set and `email` replaced by `closed-<id>@account.invalid`, which frees the address for a new signup. Supabase Auth then soft-deletes the login, which keeps its row (deleting it would cascade to this one). Once a retention purge sets `payer_user_id` NULL on their paid attempts, the purge hard-deletes the account. Nothing does that yet.

### account_deletion_emails

The email a user is still owed about their account deletion (#1052): that it started, or that signing in cancelled it. One row per user, holding the latest step. Written by the `start_account_deletion` and `reactivate_account_on_sign_in` triggers, and deleted by `claim_account_deletion_emails` when the server takes it to send.

| column                | data_type               | required / optional        | usage / purpose                                                                        | visibility |
| --------------------- | ----------------------- | -------------------------- | -------------------------------------------------------------------------------------- | --- |
| `user_id`             | `uuid`                  | required                   | The account.                                                                           | private |
| `step`                | `account_deletion_step` | required                   | `requested` or `cancelled`.                                                            | private |
| `helper_access_ended` | `boolean`               | required, default `false`  | Whether starting the deletion ended a helper's access, which the email then mentions.  | private |
| `created_at`          | `timestamptz`           | required, default `now()`  | When the step happened.                                                                | private |

Constraints on `account_deletion_emails`:

- Primary key: `(user_id)`
- Foreign key `user_id` → `users(id)`, on delete cascade
- `chk_account_deletion_emails_helper_on_request`: `(step = 'requested') OR (NOT helper_access_ended)`

### user_global_roles

Platform-wide roles held by a user (e.g. platform admin).

| column    | data_type  | required / optional | usage / purpose       | visibility |
| --------- | ---------- | ------------------- | --------------------- | --- |
| `user_id` | `uuid`     | required            | The user.             | private |
| `role_id` | `smallint` | required            | The global role held. | private |

Constraints on `user_global_roles`:

- Primary key: `(user_id, role_id)`
- Foreign key `role_id` → `roles(id)`, on delete restrict
- Foreign key `user_id` → `users(id)`, on delete cascade

### terms_acceptances

Append-only record of which Terms of Service version (with the Privacy Policy) was accepted, by whom and for whom (ADR 0010). Accepting a new version adds a row instead of overwriting the last, so the wording in force at any past moment stays answerable. Written server-side only; `version` comes from `legal.ts` on the server, never from the request. The newest row per `on_behalf` player is its current position.

- **Own Terms**: `on_behalf` is the account holder's own player. They accepted for themself, at signup or when claiming a handed-over account; `on_behalf_basis` is NULL.
- **A dependent's Terms**: `on_behalf` is the dependent. A guardian or helper accepted for the player, in the same transaction that creates or reactivates the guardianship.

| column            | data_type            | required / optional       | usage / purpose                                                                                                   | visibility |
| ----------------- | -------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------- | --- |
| `id`              | `integer`            | generated (identity)      | Row id (server-only identity).                                                                                    | private |
| `version`         | `varchar(20)`        | required                  | Version accepted: the Terms' effective date (ISO), as in `legal.ts`.                                              | private |
| `accepted_by`     | `uuid`               | optional                  | The account that accepted; NULL once that account is deleted, so the record of the acceptance stays.             | private |
| `accepted_at`     | `timestamptz`        | required, default `now()` | When it was accepted.                                                                                             | private |
| `on_behalf`       | `uuid`               | required                  | The player the Terms were accepted for: `accepted_by`'s own player, or a dependent.                               | private |
| `on_behalf_basis` | `guardianship_basis` | optional                  | The guardianship basis `accepted_by` acted under; NULL exactly when `on_behalf` is `accepted_by`'s own player.    | private |

Constraints on `terms_acceptances`:

- Primary key: `(id)`
- Foreign key `accepted_by` → `users(id)`, on delete set null
- Foreign key `on_behalf` → `players(id)`, on delete cascade
- Unique `(on_behalf, accepted_by, version)` (`uq_terms_acceptances_version`): each version is accepted once per account for itself, and once per guardian for each dependent; leading with `on_behalf` lets it also serve the newest-row-per-player lookup
- `chk_terms_acceptances_version_iso`: `version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`
- Append-only trigger: no UPDATE or DELETE, except `accepted_by` set NULL with its account, the rows deleted with their player, and a retention purge's deletes
- Not a CHECK (it needs to read `players`): `on_behalf_basis IS NULL` exactly when `on_behalf` is the player whose `user_id = accepted_by`; enforced by a trigger on insert only (the table is append-only), so the `accepted_by` set to NULL by an account deletion doesn't fail it

## Players

### players

A person who plays (#1000): an account holder's player record, or a dependent with no account. Holds only what a public profile shows, so anyone may read it: public pages read it with the session client, not the admin client. Everything private about the player is elsewhere: personal details in [player_details](#player_details) and the OKU card in [oku_verifications](#oku_verifications). National federation ids, one per country, are in [player_national_rating_ids](#player_national_rating_ids) (#1247).

| column                    | data_type      | required / optional                   | usage / purpose                                                                                           | visibility |
| ------------------------- | -------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------- | --- |
| `id`                      | `uuid`         | required, default `gen_random_uuid()` | Player id, always its own random uuid (never a users id).                                                 | public |
| `user_id`                 | `uuid`         | optional                              | The account this player signs in with; NULL for a dependent. Kept here because RLS (`can_act_for`, `app_player_id()`) goes through it. | public |
| `first_name`              | `varchar(255)` | required                              | Given name(s).                                                                                            | public |
| `last_name`               | `varchar(255)` | required                              | Family name.                                                                                              | public |
| `gender`                  | `gender`       | optional                              | Gender, for gender-restricted categories.                                                                 | public |
| `nationality`             | `char(2)`      | optional                              | ISO 3166-1 alpha-2 country code, upper case. Player's nationality.                                        | public |
| `mct_id`                  | `varchar(10)`  | optional                              | MY Chess Tour ID, e.g. `MY10000001` (#1260): the nationality's country code and a number counted per country. Assigned by a trigger when the nationality is first saved, then fixed, so its letters can differ from a corrected nationality. Used in the Swiss-Manager export for a player with no national rating id for the tournament's country. | public |
| `fide_id`                 | `integer`      | optional                              | The player's FIDE id (record in `fide_players`, ratings in `fide_ratings`).                               | public |
| `fide_rating_verified`    | `boolean`      | required, default `false`             | Whether FIDE lists the id under the player's name (#1193). Set by the profile routes and by the monthly sync (`cron/fide-ratings`). An unverified id has no rating or title, can still be changed, and is left out of the public profile; the starting rank shows it (#1310). | public |
| `avatar_path`             | `varchar(255)` | optional                              | Object path of the avatar in the `avatars` bucket, inside the player's own folder; responses build the URL. | public |
| `created_at`              | `timestamptz`  | required, default `now()`             | When the profile was created.                                                                             | public |
| `updated_at`              | `timestamptz`  | required, default `now()`             | Last update.                                                                                              | public |

Constraints on `players`:

- Primary key: `(id)`
- Foreign key `user_id` → `users(id)`, on delete cascade
- Foreign key `fide_id` → `fide_players(id)`, on delete restrict
- Unique `(user_id)` (`uq_players_user_id`)
- Unique `(fide_id)` where `fide_rating_verified` (index `uq_players_fide_id`). An unverified id isn't unique, so a mistyped number can't block its real owner
- `chk_players_fide_rating_verified_has_id`: `(fide_id IS NOT NULL) OR (NOT fide_rating_verified)`
- Unique `(mct_id)` (`uq_players_mct_id`)
- `chk_players_mct_id_shape`: `(mct_id ~ '^[A-Z]{2}[1-9][0-9]{7}$') AND (right(mct_id, 8)::integer >= 10000001)`
- `assign_mct_id`: before insert, and before update of `nationality` or `mct_id`: gives the ID with the first nationality and refuses any later change (`MCT_ID_FIXED`). Merging two records of one person (#1038) may write the ID of the record that goes away on one that has none; an ID that was never given out is refused (`MCT_ID_NOT_ISSUED`)
- `chk_players_name_not_blank`: `(btrim(first_name) <> '') AND (btrim(last_name) <> '')`
- `chk_players_nationality_iso`: `nationality ~ '^[A-Z]{2}$'`
- `chk_players_avatar_path_own_folder`: `(avatar_path IS NULL) OR (avatar_path ~ (('^players/' || id) || '/[^/]+$'))`
- `trg_players_has_details`: constraint trigger, checked at commit: every player has a `player_details` row

### mct_id_counters

The last MCT ID number given out per country (#1260). Server only. A number is never given out again, so a deleted player's ID stays unused.

| column        | data_type | required / optional | usage / purpose                                                         | visibility |
| ------------- | --------- | ------------------- | ----------------------------------------------------------------------- | --- |
| `country`     | `char(2)` | required            | ISO 3166-1 alpha-2 country code, the first two letters of the IDs.      | private |
| `last_number` | `integer` | required            | The last number given out. The row is locked while the next one is taken. | private |

Constraints on `mct_id_counters`:

- Primary key: `(country)`
- `chk_mct_id_counters_country_iso`: `country ~ '^[A-Z]{2}$'`
- `chk_mct_id_counters_last_number`: `last_number BETWEEN 10000001 AND 99999999`

### player_details

The private part of a player, one row per player, written in the same transaction as the `players` row (signup, adding a dependent). Readable by the player, whoever acts for them (`can_act_for`), and platform admins. Organizers have no policy here, since a row-level policy would show them the contact and ID columns too:

- They get their registrants' date of birth from a roster function that checks `registration.read` on the tournament (the manage page and the participant export, for pairing software, as the privacy policy says organizers receive).
- Public pages get the age from a function that returns the whole-year age only, so the date itself never leaves the database. Age changes with the calendar, so it can't be a stored or generated column.

| column          | data_type                      | required / optional | usage / purpose                                                                 | visibility |
| --------------- | ------------------------------ | ------------------- | ------------------------------------------------------------------------------- | --- |
| `player_id`     | `uuid`                         | required            | The player.                                                                     | private |
| `date_of_birth` | `date`                         | required            | Date of birth, for age categories and eligibility.                              | private: organizers get it for their registrants through the roster function; the public sees only the age |
| `contact_email` | `varchar(255)`                 | optional            | Notification address for a dependent with no login; never a sign-in identity.   | private |
| `id_type`       | `id_type` (`nric`, `passport`) | optional            | Kind of identity document the number comes from. Set once, with the two below (#1037). | private |
| `id_hash`       | `char(64)`                     | optional            | HMAC-SHA256 of the country and the normalised number with a server secret, in hex. The country is `players.nationality` for a passport and always `MY` for an `nric` ([ADR 0042](../adr/0042-identity-number-hashing.md)). | private |
| `id_last4`      | `char(4)`                      | optional            | Last 4 characters, for display.                                                 | private |
| `updated_at`    | `timestamptz`                  | required, default `now()` | Last update.                                                              | private |

Constraints on `player_details`:

- Primary key: `(player_id)`
- Foreign key `player_id` → `players(id)`, on delete cascade
- Unique `uq_player_details_identity`: `(id_type, id_hash)`, so a person has one player record
- `chk_player_details_contact_email_lower`: `contact_email = lower(contact_email)`
- `chk_player_details_identity_complete`: `num_nonnulls(id_type, id_hash, id_last4) IN (0, 3)`
- `chk_player_details_id_hash_hex`: `id_hash ~ '^[0-9a-f]{64}$'`
- Not a CHECK (it needs to read `players`): `contact_email` is set only for a dependent (`players.user_id IS NULL`); enforced by a trigger

### player_national_rating_ids

A player's ids with national chess federations, at most one per country (#1247, [ADR 0045](../adr/0045-one-national-rating-id-per-country.md)). A national-rated tournament uses the id and rating of its `venue_country`. Public like `players`, and written only by the service role.

| column        | data_type     | required / optional       | usage / purpose                                                                                     | visibility |
| ------------- | ------------- | ------------------------- | --------------------------------------------------------------------------------------------------- | --- |
| `player_id`   | `uuid`        | required                  | Player id.                                                                                          | public |
| `country`     | `char(2)`     | required                  | ISO 3166-1 alpha-2 country of the federation, upper case.                                           | public |
| `national_rating_id` | `integer`     | required                  | The federation's player id. Its record is in `national_players` and its ratings in `national_ratings` once it's verified. | public |
| `verified`    | `boolean`     | required, default `false` | Whether the federation lists the id under the player's name (#1192). Set by the profile routes and by the monthly import (`verify_national_rating_ids`). An unverified id has no rating, can still be changed, and is left out of the public profile; the starting rank shows it (#1310). Ids from a country whose list isn't imported stay unverified. | public |
| `updated_at`  | `timestamptz` | required, default `now()` | When the id was last changed or verified. Of two players with the same unverified id and a matching name, the older row gets it. | public |

Constraints on `player_national_rating_ids`:

- Primary key: `(player_id, country)`
- Foreign key `player_id` → `players(id)`, on delete cascade
- No foreign key from `(national_rating_id, country)` to `national_players`: an unverified id may not be listed yet
- Unique `(country, national_rating_id)` where `verified` (index `uq_player_national_rating_ids_verified`): a verified id is unique within its federation. An unverified one isn't, so a mistyped number can't block its real owner
- `chk_player_national_rating_ids_country_iso`: `country ~ '^[A-Z]{2}$'`
- `chk_player_national_rating_ids_national_rating_id_positive`: `national_rating_id > 0`

### oku_verifications

A player's OKU card and its review. One row per player, overwritten rather than appended because the card is sensitive: a new upload replaces `document_path`, `submitted_by` and `submitted_at`, deletes the old file from the `oku-documents` bucket, sets `status` back to `pending` and clears the review columns. No history of earlier cards is kept. Each upload has its own file name, so `document_path` also says which card a review is for: the review route only updates the row while `document_path` is still the one the admin saw (#1053).

**Whether a player is verified** is `oku_verified(players)`, a PostgREST computed field: `players?select=first_name,oku_verified` returns `true` when the player's card is `approved`. It's health data, so a client gets the answer only about players they may act for (`can_act_for`) and `false` about anyone else (#1180); the server, which shows organizers their own participants, gets the real answer. The table itself has no public policy.

| column            | data_type     | required / optional       | usage / purpose                                  | visibility |
| ----------------- | ------------- | ------------------------- | ------------------------------------------------ | --- |
| `player_id`                    | `uuid`         | required | Player id | private |
| `status`            | `approval_status`   | required, default `'pending'`            | OKU (disability) verification state; `approved` unlocks OKU fee tiers.                                       | private: `oku_verified` says whether it is `approved` |
| `document_path`     | `text`         | required                              | Path of the uploaded OKU card in the private `oku-documents` bucket.                                         | private |
| `submitted_by`       | `uuid`         | optional                              | The player, or the guardian who uploaded                                                                             | private |
| `submitted_at`       | `timestamptz`         | required, default `now()`                              |                                                                              | private |
| `reviewed_by`       | `uuid`         | optional                              | Admin who reviewed the OKU card.                                                                             | private |
| `reviewed_at`       | `timestamptz`  | optional                              | When the OKU card was reviewed.                                                                              | private |
| `review_note`       | `text`         | optional                              | The admin's note on the review; required when the OKU card is rejected.                                      | private |

Constraints on `oku_verifications`:

- Primary key: `(player_id)`
- Foreign key `player_id` → `players(id)`, on delete cascade
- Foreign key `submitted_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- `chk_oku_verifications_review_note`: `((status <> 'rejected') OR (review_note IS NOT NULL)) AND ((status <> 'pending') OR (review_note IS NULL))`
- `chk_oku_verifications_reviewed_at`: `(status <> 'pending') = (reviewed_at IS NOT NULL)`
- `chk_oku_verifications_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_oku_verifications_document_path_own_folder`: `document_path ~ (('^players/' || player_id) || '/oku/[^/]+$')`; the card stays in the player's own folder


### fide_players

FIDE's record for each FIDE id, one row per id, filled by the Lichess lookup (#767). Public data, written only by the service role, and not audited. It is the parent of `players.fide_id` and `fide_ratings.id`, and rows are never deleted. A player can only claim an id that has a row here. An id FIDE hasn't listed yet gets one with no name (#1193), which the monthly sync fills in.

| column       | data_type      | required / optional       | usage / purpose                                                               | visibility |
| ------------ | -------------- | ------------------------- | ----------------------------------------------------------------------------- | --- |
| `id`         | `integer`      | required                  | FIDE player id.                                                               | public |
| `name`       | `varchar(255)` | optional                  | Name as FIDE lists it, which the player's name is matched against; NULL until FIDE lists the id (#1193). | public |
| `title`      | `chess_title`  | optional                  | FIDE title (GM, IM, …); NULL when none.                                       | public |
| `federation` | `char(3)`      | optional                  | Code of the federation FIDE lists the player under (`MAS`, or `FID` for one playing under FIDE itself), used in the Swiss-Manager export (#1234); NULL until a lookup or sync since 520. | public |
| `status`     | `player_status` | required, default `'active'` | `inactive` when FIDE flags the player inactive (Lichess's `inactive` field), else `active`. | public |
| `created_at` | `timestamptz`  | required, default `now()` | When the id was first looked up.                                              | public |
| `updated_at` | `timestamptz`  | required, default `now()` | When a lookup or sync last wrote the name, title, federation or status.                   | public |

Constraints on `fide_players`:

- Primary key: `(id)`
- `chk_fide_players_id_positive`: `id > 0`
- `chk_fide_players_name_not_blank`: `btrim(name) <> ''`
- `chk_fide_players_federation_format`: `federation ~ '^[A-Z]{3}$'`

### fide_ratings

Monthly FIDE ratings history, keyed by FIDE id (#1005). Points at `fide_players`, not `players`: a rating belongs to the federation's player and can outlive a player's claim to the id. Public data, written only by the service role, and not audited. The sync (through Lichess, #767) gets current ratings with no rating-list period, so `month` is the Malaysia month the sync ran in: a second sync in the same month overwrites that row, and the next month adds one. The newest month per id is the current rating.

| column       | data_type     | required / optional       | usage / purpose                                  | visibility |
| ------------ | ------------- | ------------------------- | ------------------------------------------------ | --- |
| `id`         | `integer`     | required                  | FIDE player id (`fide_players.id`).              | public |
| `month`      | `date`        | required                  | First day of the Malaysia month the sync ran in. | public |
| `standard`   | `smallint`    | optional                  | Standard rating (NULL when FIDE has none).       | public |
| `rapid`      | `smallint`    | optional                  | Rapid rating (NULL when none).                   | public |
| `blitz`      | `smallint`    | optional                  | Blitz rating (NULL when none).                   | public |
| `updated_at` | `timestamptz` | required, default `now()` | When the row was last written by a sync.         | public |

Constraints on `fide_ratings`:

- Primary key: `(id, month)`
- Foreign key `id` → `fide_players(id)`, on delete cascade
- `chk_fide_ratings_month_first_day`: `month = (date_trunc('month', (month)::timestamp))::date`
- `chk_fide_ratings_positive`: `(standard > 0) AND (rapid > 0) AND (blitz > 0)`

### national_players

A national federation's record for each of its player ids, one row per `(id, country)`, kept when a player deletes their account and filled by the monthly rating-list import (#1007, [ADR 0040](../adr/0040-mcf-ratings-are-imported-from-its-published-list.md)). MCF publishes its list as an Excel file; only `id_no` and `name` are kept from it, plus the rating in `national_ratings` (the FIDE columns come from Lichess instead, and the rest is already on `players` or unused). Public data, written only by the service role, and not audited. It is the parent of `national_ratings.(id, country)`. The import never deletes a row; one goes only with its player's account (#1050). An id in [player_national_rating_ids](#player_national_rating_ids) is verified only if it has a row here under the player's name.

| column       | data_type             | required / optional          | usage / purpose                                                                                         | visibility |
| ------------ | --------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------- | --- |
| `id`         | `integer`             | required                     | The federation's player id (MCF `id_no`).                                                               | public |
| `country`    | `char(2)`             | required                     | ISO 3166-1 alpha-2 country of the federation.                                                           | public |
| `name`       | `varchar(255)`        | required                     | Name as the federation lists it.                                                                        | public |
| `status`     | `player_status` | required, default `'active'` | `active` when the id is on the federation's newest imported list, `inactive` when it's missing from it. | public |
| `created_at` | `timestamptz`         | required, default `now()`    | When the id first appeared in an imported list.                                                         | public |
| `updated_at` | `timestamptz`         | required, default `now()`    | When an import last wrote the name or status.                                                           | public |

Constraints on `national_players`:

- Primary key: `(id, country)`
- `chk_national_players_id_positive`: `id > 0`
- `chk_national_players_country_iso`: `country ~ '^[A-Z]{2}$'`
- `chk_national_players_name_not_blank`: `btrim(name) <> ''`

### national_ratings

Monthly national ratings history, keyed by the federation's country and its own player id (#1005). Points at `national_players`, not `players`: a rating belongs to the federation's player and can outlive a player's claim to the id. Public data, written only by the service role, and not audited. MCF (Malaysia) is the only federation imported so far (#1007). The newest month per `(country, id)` is the current rating.

| column       | data_type     | required / optional       | usage / purpose                                              | visibility |
| ------------ | ------------- | ------------------------- | ------------------------------------------------------------ | --- |
| `id`         | `integer`     | required                  | The federation's player id (`national_players.id`).          | public |
| `country`    | `char(2)`     | required                  | Country of the federation (`national_players.country`).      | public |
| `month`      | `date`        | required                  | First day of the month the rating belongs to.                | public |
| `rating`     | `smallint`    | optional                  | National rating.                                             | public |
| `updated_at` | `timestamptz` | required, default `now()` | When the row was last written by an import.                  | public |

Constraints on `national_ratings`:

- Primary key: `(id, country, month)`
- Foreign key `(id, country)` → `national_players(id, country)`, on delete cascade
- `chk_national_ratings_month_first_day`: `month = (date_trunc('month', (month)::timestamp))::date`
- `chk_national_ratings_positive`: `rating > 0`

### guardianships

A guardian (parent of a minor) or helper (carer of an adult) allowed to act for a player (#705). Audited. Kept until either side is deleted: the guardian can't start deleting their account while a guardianship is `active` (see [users](#users)), so the cascade only removes ended ones. Creating or reactivating one records the Terms the guardian accepted for the player in [terms_acceptances](#terms_acceptances), in the same transaction.

| column                 | data_type                           | required / optional                   | usage / purpose                                                                                    | visibility |
| ---------------------- | ----------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- | --- |
| `id`                   | `uuid`                              | required, default `gen_random_uuid()` | Guardianship id.                                                                                   | private |
| `guardian_user_id`     | `uuid`                              | required                              | The account acting for the player.                                                                 | private |
| `dependent_player_id`  | `uuid`                              | required                              | The player acted for.                                                                              | private |
| `relationship`         | `guardianship_relationship`         | required                              | Parent, legal guardian, carer, coach or other.                                                     | private |
| `basis`                | `guardianship_basis`                | required                              | `minor` (parent/guardian of an under-18) or `authorised` (an adult player authorised this helper). | private |
| `status`               | `guardianship_status`               | required, default `'active'`          | `active`, `revoked`, or `claimed` (the dependent took their record over).                          | private |
| `authorisation_method` | `guardianship_authorisation_method` | optional                              | How an adult's guardianship was set up (helper invite or attestation); NULL for a minor.           | private |
| `created_at`           | `timestamptz`                       | required, default `now()`             | When the guardianship started.                                                                     | private |
| `revoked_at`           | `timestamptz`                       | optional                              | When it was revoked.                                                                               | private |

Constraints on `guardianships`:

- Primary key: `(id)`
- Foreign key `dependent_player_id` → `players(id)`, on delete cascade
- Foreign key `guardian_user_id` → `users(id)`, on delete cascade
- Unique `(guardian_user_id, dependent_player_id)` (`uq_guardianships_pair`)
- Unique `(dependent_player_id)` where `status = 'active'` (index `uq_guardianships_one_active`): one active guardianship per player, whatever the method (#1037)
- `chk_guardianships_authorisation_for_basis`: `(basis = 'minor') = (authorisation_method IS NULL)`
- `chk_guardianships_minor_relationship`: `(basis <> 'minor') OR (relationship IN ('parent', 'legal_guardian'))`
- `chk_guardianships_revoked_after_created`: `(revoked_at IS NULL) OR (revoked_at >= created_at)`
- `chk_guardianships_revoked_at`: `(status = 'revoked') = (revoked_at IS NOT NULL)`

### guardianship_age_out_notices

Which age-out email (#721) went out for which minor guardianship, so each stage is sent once. Service role only.

| column            | data_type                    | required / optional       | usage / purpose                     | visibility |
| ----------------- | ---------------------------- | ------------------------- | ----------------------------------- | --- |
| `guardianship_id` | `uuid`                       | required                  | The minor guardianship.             | private |
| `stage`           | `guardianship_age_out_stage` | required                  | `upcoming`, `turned_18` or `ended`. | private |
| `sent_at`         | `timestamptz`                | required, default `now()` | When the notice was recorded/sent.  | private |

Constraints on `guardianship_age_out_notices`:

- Primary key: `(guardianship_id, stage)`
- Foreign key `guardianship_id` → `guardianships(id)`, on delete cascade

### account_handover

A guardian handing a dependent's record over to the player (#720). One row per attempt; server-only.

| column                | data_type              | required / optional           | usage / purpose                                                              | visibility |
| --------------------- | ---------------------- | ----------------------------- | ---------------------------------------------------------------------------- | --- |
| `id`                  | `integer`              | generated (identity)          | Claim id (server-only identity).                                             | private |
| `dependent_player_id` | `uuid`                 | required                      | The dependent player being handed over.                                      | private |
| `guardian_user_id`    | `uuid`                 | required                      | The guardian who started the handover.                                       | private |
| `target_email`               | `varchar(255)`         | required                      | The dependent's address (lower-cased); the new account must reach this mailbox. | private |
| `token_hash`          | `char(64)`             | required                      | SHA-256 (hex) of the emailed token; the token itself is never stored. A resend issues a new token and moves `expires_at` forward. | private |
| `status`              | `invitation_status` | required, default `'pending'` | `pending`, `accepted`, `declined` or `revoked`.                                        | private |
| `sent_at`             | `timestamptz`          | required, default `now()`     | When it was first sent (never changes).                                      | private |
| `expires_at`          | `timestamptz`          | required                      | When the link stops working (72 hours after the last send).                  | private |
| `responded_at`         | `timestamptz`          | optional                      | When the player responded.                                                    | private |
| `revoked_at`          | `timestamptz`          | optional                      | When the guardian revoked the handover.                                      | private |
| `auth_user_id`        | `uuid`                 | optional                      | The auth user the claim was bound to on acceptance.                          | private |

Constraints on `account_handover`:

- Primary key: `(id)`
- Foreign key `dependent_player_id` → `players(id)`, on delete cascade
- Foreign key `guardian_user_id` → `users(id)`, on delete cascade
- Unique `(token_hash)` (`uq_account_handover_token_hash`)
- Unique `(dependent_player_id)` where `status = 'pending'` (index `uq_account_handover_one_pending`)
- Unique `(canonical_email(target_email))` where `status = 'pending'` (index `uq_account_handover_pending_target_email`)
- `chk_account_handover_accepted`: `(status = 'accepted') = (auth_user_id IS NOT NULL)`
- `chk_account_handover_responded`: `(status IN ('accepted', 'declined')) = (responded_at IS NOT NULL)`
- `chk_account_handover_email_lower`: `target_email = lower(target_email)`
- `chk_account_handover_expires_after_sent`: `expires_at > sent_at`
- `chk_account_handover_revoked`: `(status = 'revoked') = (revoked_at IS NOT NULL)`
- Started or renewed only through `start_account_handover`, and accepted only through `accept_account_handover`, which does every write in one transaction (`0069_account_handover_functions.sql`). The login itself is made first, through Supabase Auth; the route deletes it when the function refuses.

### profile_claim_requests

An adult with no guardian asks to claim their old profile. A row exists only when the details they gave matched one, so the claimant can't read it: that would tell them whether a person has a record here (#1263). They see `users.profile_claim_requested_at`, which every request sets, matching or not.

| column             | data_type         | required / optional                   | usage / purpose                                   | visibility |
| ------------------ | ----------------- | ------------------------------------- | ------------------------------------------------- | --- |
| `id`               | `uuid`            | required, default `gen_random_uuid()` | Request id.                                       | private |
| `player_id`        | `uuid`            | required                              | The orphaned player being claimed.                | private |
| `user_id`          | `uuid`            | required                              | The claimant's account.                           | private |
| `status`           | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected`.              | private |
| `reviewed_by`      | `uuid`            | optional                              | Admin who reviewed the request.                   | private |
| `reviewed_at`      | `timestamptz`     | optional                              | When the request was reviewed.                    | private |
| `review_note`      | `text`            | optional                              | The admin's note on the decision; required on rejection, and shown to the claimant in the rejection email. | private |
| `created_at`       | `timestamptz`     | required, default `now()`             | When the request was made.                        | private |

Constraints on `profile_claim_requests`:

- Primary key: `(id)`
- Foreign key `player_id` → `players(id)`, on delete cascade
- Foreign key `user_id` → `users(id)`, on delete cascade
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Unique `(player_id)` where `status = 'pending'` (index `uq_profile_claim_requests_one_pending`); at most one pending request per player (#1038)
- `chk_profile_claim_requests_review_note`: `((status <> 'rejected') OR (review_note IS NOT NULL)) AND ((status <> 'pending') OR (review_note IS NULL))`
- `chk_profile_claim_requests_reviewed_at`: `(status <> 'pending') = (reviewed_at IS NOT NULL)`
- `chk_profile_claim_requests_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_profile_claim_requests_reviewed_after_created`: `(reviewed_at IS NULL) OR (reviewed_at >= created_at)`
- Written only through three functions: `request_profile_claim` adds a request when the name (case and spaces ignored) and the identity document match an adult player with no account and no active guardian, sets the claimant's `users.profile_claim_requested_at` either way, and returns the new request's id so the server can email the admins once; `approve_profile_claim` moves what the claimant's newer player holds onto the claimed one (a national rating id only for a country the claimed one has none for, #1247), deletes the newer one and links the account, in one transaction; `reject_profile_claim` needs a reason.


### helper_invitations

A player inviting a carer to help them (#719); accepting creates an `authorised` guardianship.

| column            | data_type                   | required / optional                   | usage / purpose                                    | visibility |
| ----------------- | --------------------------- | ------------------------------------- | -------------------------------------------------- | --- |
| `id`              | `uuid`                      | required, default `gen_random_uuid()` | Invitation id.                                     | private |
| `player_user_id`  | `uuid`                      | required                              | The player who invited.                            | private |
| `target_email`           | `varchar(255)`              | required                              | Helper's address, lower-cased.                     | private |
| `relationship`    | `guardianship_relationship` | required                              | Relationship to the player (not `legal_guardian`). | private |
| `token_hash`      | `char(64)`                  | required                              | SHA-256 (hex) of the emailed token. A resend issues a new token and moves `expires_at` forward. | private |
| `status`          | `invitation_status`         | required, default `'pending'`         | `pending`, `accepted`, `declined` or `revoked`.    | private |
| `sent_at`         | `timestamptz`               | required, default `now()`             | When it was first sent (never changes).            | private |
| `expires_at`      | `timestamptz`               | required                              | When it expires (72 hours after the last send).    | private |
| `responded_at`    | `timestamptz`               | optional                              | When the helper accepted or declined it.           | private |
| `revoked_at`      | `timestamptz`               | optional                              | When the player revoked it.                        | private |
| `guardianship_id` | `uuid`                      | optional                              | Guardianship created on acceptance.                | private |

Constraints on `helper_invitations`:

- Primary key: `(id)`
- Foreign key `guardianship_id` → `guardianships(id)`, on delete cascade
- Foreign key `player_user_id` → `users(id)`, on delete cascade
- Unique `(token_hash)` (`uq_helper_invitations_token_hash`)
- Unique `(player_user_id, canonical_email(target_email))` where `status = 'pending'` (index `uq_helper_invitations_one_pending`)
- `chk_helper_invitations_accepted_links_guardianship`: `(status = 'accepted') = (guardianship_id IS NOT NULL)`
- `chk_helper_invitations_email_lower`: `target_email = lower(target_email)`
- `chk_helper_invitations_expires_after_sent`: `expires_at > sent_at`
- `chk_helper_invitations_relationship`: `relationship <> 'legal_guardian'`
- `chk_helper_invitations_responded`: `(status IN ('accepted', 'declined')) = (responded_at IS NOT NULL)`
- `chk_helper_invitations_revoked`: `(status = 'revoked') = (revoked_at IS NOT NULL)`

### sensitive_data_consents

Record of explicit consent for health (OKU) data (#451), one row per grant. A new grant adds a row. Withdrawing doesn't add a row: it sets `withdrawn_at`, `withdrawn_by` and `withdrawn_on_behalf_basis` on the current grant, which is the only change a row takes. The newest row per player and category is the current position: consent is held while its `withdrawn_at` is NULL.

| column            | data_type                 | required / optional       | usage / purpose                                                            | visibility |
| ----------------- | ------------------------- | ------------------------- | -------------------------------------------------------------------------- | --- |
| `id`              | `integer`                 | generated (identity)      | Row id; the highest is the newest.                                         | private |
| `player_id`       | `uuid`                    | required                  | Whose data the consent covers.                                             | private |
| `category`        | `sensitive_data_category` | required                  | `health` (the OKU card).                                                   | private |
| `version`         | `varchar(20)`             | required                  | Consent wording version shown.                                             | private |
| `granted_by`      | `uuid`                    | optional                  | Guardian or helper who recorded it for the player, or the acting player; NULL once that account is deleted. | private |
| `on_behalf_basis` | `guardianship_basis`      | optional                  | The guardianship basis `granted_by` acted under. NULL if self user                           | private |
| `created_at`      | `timestamptz`             | required, default `now()` | When it was recorded.                                                      | private |
| `withdrawn_at`         | `timestamptz`                 | optional                  | When it was withdrawn. Health consent: the player's OKU card is deleted in the same transaction.                                  | private |
| `withdrawn_by`         | `uuid`                 | optional                  | Who withdrew it.                                  | private |
| `withdrawn_on_behalf_basis`         | `guardianship_basis`                 | optional                  | Basis withdrawn_by acted under.                                  | private |

Constraints on `sensitive_data_consents`:

- Primary key: `(id)`
- Foreign key `granted_by` → `users(id)`, on delete set null
- Foreign key `player_id` → `players(id)`, on delete cascade
- Foreign key `withdrawn_by` → `users(id)`, on delete set null
- `chk_sensitive_data_consents_withdrawn_after_created`: `(withdrawn_at IS NULL) OR (withdrawn_at >= created_at)`
- `chk_sensitive_data_consents_withdrawn_by`: `(withdrawn_by IS NULL) OR (withdrawn_at IS NOT NULL)`
- `chk_sensitive_data_consents_withdrawn_basis`: `(withdrawn_on_behalf_basis IS NULL) OR (withdrawn_at IS NOT NULL)`
- Not a CHECK (it needs to read `players`): `on_behalf_basis IS NULL` exactly when `player_id` is `granted_by`'s own player, and `withdrawn_on_behalf_basis IS NULL` exactly when it is `withdrawn_by`'s own player; checked by a trigger when the grant is recorded and when it is withdrawn

## Organizations

### organizations

An organizing body (sports body, company, society, institution or independent organizer) that runs tournaments. Approved organizations are publicly readable, so nothing private is stored here. Organizer Agreement acceptances are in [organizer_agreement_acceptances](#organizer_agreement_acceptances).

| column                  | data_type         | required / optional                   | usage / purpose                                                                                    | visibility |
| ----------------------- | ----------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- | --- |
| `id`                    | `uuid`            | required, default `gen_random_uuid()` | Organization id.                                                                                   | public |
| `name`                  | `varchar(255)`    | required                              | Display name; unique (case-insensitive) among approved, active organizations.                      | public |
| `slug`                  | `varchar(255)`    | optional                              | Public URL identity (`/organizations/<slug>`), assigned at approval from the name; NULL until approved. Kept when the name changes, so links keep working. | public |
| `description`           | `text`            | optional                              | Public description.                                                                                | public |
| `avatar_path`           | `varchar(255)`    | optional                              | Object path of the logo in the `avatars` bucket, in the organization's own folder.                 | public |
| `links`                 | `jsonb`           | optional                              | Public links, a JSON array of `{label, url}`.                                                      | public |
| `email`                 | `varchar(255)`    | optional                              | Public contact email.                                                                              | public |
| `phone`                 | `varchar(16)`     | optional                              | Public phone number in E.164 format.                                                               | public |
| `approved_at`           | `timestamptz`     | optional                              | When an application was approved; set by the approve function. Drives public visibility and the name index. | public |
| `created_by`            | `uuid`            | optional                              | Who applied.                                                                                       | leaked: anyone (approved organizations are public) |
| `created_at`            | `timestamptz`     | required, default `now()`             | When the application was created.                                                                  | public |
| `updated_at`            | `timestamptz`     | required, default `now()`             | Last update.                                                                                       | public |
| `deleted_at`            | `timestamptz`     | optional                              | Soft-delete time.                                                                                  | public |

Constraints on `organizations`:

- Primary key: `(id)`
- Foreign key `created_by` → `users(id)`, on delete set null
- Unique `(lower(name))` where `(deleted_at IS NULL) AND (approved_at IS NOT NULL)` (index `uq_organizations_name_active`)
- Unique `(slug)` (index `uq_organizations_slug`): soft-deleted organizations keep theirs, so an old link never leads to a different organization
- `chk_organizations_approved_slug`: `(approved_at IS NULL) = (slug IS NULL)`
- `chk_organizations_slug_format`: `(slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$') AND (slug <> 'apply')`; `apply` is taken by the `/organizations/apply` page
- `chk_organizations_links_array`: `jsonb_typeof(links) = 'array'`
- `chk_organizations_phone_e164`: `phone ~ '^\+[1-9][0-9]{6,14}$'`
- `chk_organizations_avatar_path_own_folder`: `(avatar_path IS NULL) OR (avatar_path ~ (('^organizations/' || id) || '/[^/]+$'))`

### organizer_agreement_acceptances

Append-only record of which Organizer Agreement version an organization accepted, and who accepted it for the organization (ADR 0010): in the application, then again for each new version. Kept off `organizations`, which is publicly readable, and appended rather than overwritten, so the version in force for a past payout or claw-back stays answerable. Written server-side only; `version` comes from `legal.ts`. The money functions refuse to move money unless a row exists for the organization at `current_organizer_agreement_version()`.

| column            | data_type     | required / optional       | usage / purpose                                                                   | visibility |
| ----------------- | ------------- | ------------------------- | --------------------------------------------------------------------------------- | --- |
| `id`              | `integer`     | generated (identity)      | Row id (server-only identity).                                                    | private |
| `organization_id` | `uuid`        | required                  | The organization bound by the agreement.                                          | private |
| `version`         | `varchar(20)` | required                  | Version accepted: the agreement's effective date (ISO), as in `legal.ts`.         | private |
| `accepted_by`     | `uuid`        | optional                  | The owner who accepted it for the organization; NULL once that account is deleted. | private |
| `accepted_at`     | `timestamptz` | required, default `now()` | When it was accepted.                                                             | private |

Constraints on `organizer_agreement_acceptances`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `accepted_by` → `users(id)`, on delete set null
- Unique `(organization_id, version)` (`uq_organizer_agreement_acceptances_version`)
- `chk_organizer_agreement_acceptances_version_iso`: `version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`
- Append-only trigger: no UPDATE or DELETE, except `accepted_by` set NULL with its account, the rows deleted with their organization, and a retention purge's deletes

### organization_applications

History of an organizer application (#582). Append-only: every submission is a new row and is never overwritten; a resubmission after a rejection adds another row. The only change a row takes is its review, `pending` → `approved` or `rejected`. Written server-side only; the applicant (`submitted_by`) can read their own submissions, and platform admins with `platform.org_application.read` can read them all.

| column                 | data_type         | required / optional       | usage / purpose                                                                                                                   | visibility |
| ---------------------- | ----------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --- |
| `id`                   | `integer`         | generated (identity)      | Submission id (server-only identity).                                                                                             | private |
| `organization_id`      | `uuid`            | required                  | The organization applied for.                                                                                                     | private |
| `registered_name`      | `varchar(255)`    | required                  | Legal registered name.                                                                                                            | private |
| `registration_number`  | `varchar(100)`    | optional                  | SSM/ROS registration number; required unless `independent` or `institution`.                                                                   | private |
| `entity_type`          | `org_entity_type` | required                  | `sports_body`, `company`, `society`, `institution`, or `independent`; decides which documents and registration number are needed. `sports_body` also asks for the sports-body pricing plan, which the reviewer grants or refuses separately ([organization_pricing_plans](#organization_pricing_plans)). | private |
| `past_tournament_refs` | `text`            | optional                  | Past tournaments named in the application, as evidence of experience.                                                             | private |
| `status`               | `approval_status` | required, default `'pending'` | `pending`, `approved` or `rejected`.                                                                                          | private |
| `submitted_by`         | `uuid`            | optional                  | Who submitted the application; NULL once that account is deleted.                                                                 | private |
| `submitted_at`         | `timestamptz`     | required, default `now()` | When it was submitted.                                                                                                            | private |
| `reviewed_by`          | `uuid`            | optional                  | Admin who reviewed it.                                                                                                            | private |
| `reviewed_at`          | `timestamptz`     | optional                  | When it was reviewed.                                                                                                             | private |
| `review_note`          | `text`            | optional                  | The admin's note on the decision; required on rejection.                                                                          | private |

Constraints on `organization_applications`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `submitted_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- A registration number belongs to at most one approved organization of the same entity type that isn't deleted (#1174). It is compared in upper case without spaces or dashes (`normalize_registration_number`). `review_organization_application` checks it under a lock on the number and raises `REGISTRATION_NUMBER_TAKEN`. No unique index can do it, because `deleted_at` is on `organizations`. Pending applications can share a number
- Unique `(organization_id)` where `status IN ('pending', 'approved')` (index `uq_organization_applications_one_active`); one open submission at a time, an organization is approved once, and no new submission after approval
- `chk_organization_applications_registration_number`: `(entity_type IN ('independent', 'institution')) OR (registration_number IS NOT NULL)`
- `chk_organization_applications_company_registration_number`: `(entity_type <> 'company') OR (registration_number ~ '^[0-9]{12}$')`; the new SSM number, without the old one (#1174)
- `chk_organization_applications_review_note`: `((status <> 'rejected') OR (review_note IS NOT NULL)) AND ((status <> 'pending') OR (review_note IS NULL))`
- `chk_organization_applications_reviewed_at`: `(status <> 'pending') = (reviewed_at IS NOT NULL)`
- `chk_organization_applications_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_organization_applications_reviewed_after_submitted`: `(reviewed_at IS NULL) OR (reviewed_at >= submitted_at)`
- Append-only trigger: no DELETE; UPDATE only while `OLD.status = 'pending'`, and only of `status`, `reviewed_by`, `reviewed_at` and `review_note`

### organization_pricing_plans

Which pricing plan an organization is on, and the plans it was on before (#1058). Append-only: the latest row is the organization's current plan, and every approved organization has at least one row.

- **At approval:** `review_organization_application` writes the first row in the same transaction as the approval; who approved it and when is on the approved [organization_applications](#organization_applications) row. The plan is `sports_body` only when the application's `entity_type` is `sports_body` **and** the reviewer verified that the organization is a national or state sports body. Otherwise it is `standard`. The entity type alone isn't enough, because district associations and clubs also register with the Sports Commissioner's Office.
- **After approval:** a platform admin can change the plan (`set_organization_pricing_plan`), to correct a review, or to grant or withdraw the sports-body plan. The change needs a `reason` (#1063).
- **Only later tournaments are affected.** A change applies to tournaments published after it, because a tournament's commission terms (`tournament_details.commission_rate` and `commission_min_cents`) are fixed from its plan when it leaves draft. The plan a tournament was published under is the organization's latest row created at or before `tournaments.published_at`.

The plan is kept off `organizations`, which is publicly readable. Written server-side only; the organization's staff with `pricing_plan.read` can read their own rows, without the `reason`: clients have no grant on that column, and the admin page reads it as the service role.

| column            | data_type      | required / optional       | usage / purpose                                                                                     | visibility |
| ----------------- | -------------- | ------------------------- | --------------------------------------------------------------------------------------------------- | --- |
| `id`              | `integer`      | generated (identity)      | Row id (server-only identity).                                                                      | private |
| `organization_id` | `uuid`         | required                  | The organization.                                                                                   | private |
| `plan`            | `pricing_plan` | required                  | `standard` or `sports_body`.                                                                        | private |
| `reason`          | `text`         | optional                  | Why an admin changed the plan, e.g. a certificate reference; NULL on the row the approval writes. | private: platform admins |
| `created_at`      | `timestamptz`  | required, default `now()` | When it was set.                                                                                    | private |

Constraints on `organization_pricing_plans`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- `chk_organization_pricing_plans_reason`: `btrim(reason) <> ''`
- Append-only trigger: no UPDATE or DELETE

### organization_bank_accounts

Where an organization's payouts go. Its holder name is matched against the `registered_name` on the organization's approved [organization_applications](#organization_applications) row (#374); a mismatch waits for admin review. Appended, never overwritten: each submission is a new row and deactivates the previous one, so `payouts.recipient_org_bank_acc_id` always shows which details a payout was sent to. Full account numbers are kept only for the current account. When a row is replaced it is deleted if no payout and no CHIP verification fee ([ledger](#ledger), [pending_gateway_fees](#pending_gateway_fees)) points at it, and otherwise masked (`redacted_at`).

| column                  | data_type             | required / optional                   | usage / purpose                                                                                    | visibility |
| ----------------------- | --------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- | --- |
| `id`                    | `uuid`                | required, default `gen_random_uuid()` | Submission id; also the CHIP Send `reference`. A late CHIP verdict for an inactive row is ignored. | private |
| `organization_id`       | `uuid`                | required                              | Owning organization.                                                                               | private |
| `bank_name`             | `varchar(100)`        | required                              | Bank display name, derived from `bank_code`.                                                       | private |
| `bank_code`             | `varchar(11)`         | required                              | SWIFT/BIC code, e.g. `MBBEMYKL`.                                                                   | private |
| `account_holder`        | `varchar(255)`        | required                              | Holder name as typed.                                                                              | private |
| `account_number`        | `varchar(50)`         | required                              | Account number, digits only; masked to `****` and the last four digits once redacted.              | private |
| `status`                | `bank_account_status` | required, default `'pending'`         | `pending`, `verified`, `rejected` or `name_mismatch` (held for admin review).                      | private |
| `is_active`             | `boolean`             | required, default `true`              | The owner's current account. A new submission deactivates the previous row.                        | private |
| `gateway_bank_account_id`  | `bigint`              | optional                              | CHIP Send bank account id.                                                                         | private |
| `checked_at`            | `timestamptz`         | optional                              | When CHIP Send returned its verdict: `verified`, `rejected` or `name_mismatch`.                    | private |
| `rejection_reason`      | `text`                | optional                              | Why verification failed.                                                                           | private |
| `gateway_bank_holder_name` | `varchar(255)`        | optional                              | Holder name CHIP Send got from the bank.                                                           | private |
| `reviewed_by`           | `uuid`                | optional                              | Admin who reviewed a name mismatch.                                                                | private |
| `reviewed_at`           | `timestamptz`         | optional                              | When the mismatch was reviewed.                                                                    | private |
| `review_note`           | `text`                | optional                              | The admin's reason for the decision.                                                               | private |
| `redacted_at`           | `timestamptz`         | optional                              | When the account number was masked.                                                                | private |
| `created_by`            | `uuid`                | optional                              | Who submitted the details.                                                                         | private |
| `created_at`            | `timestamptz`         | required, default `now()`             | When the details were submitted.                                                                   | private |

Constraints on `organization_bank_accounts`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `created_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Unique `(id, organization_id)` (index `uq_organization_bank_accounts_id_organization`): the target of the same-recipient foreign key from `payouts`
- Unique `(organization_id)` where `is_active` (index `uq_organization_bank_accounts_active`): one current account per organization
- Unique `(bank_code, account_number)` where `is_active` (index `uq_organization_bank_accounts_destination`): two organizations can't be paid into the same account; an organization can go back to an account it used before
- `chk_organization_bank_accounts_account_number_digits`: `CASE WHEN redacted_at IS NULL THEN account_number ~ '^[0-9]{5,20}$' ELSE (account_number ~ '^\*{4}[0-9]{4}$') AND NOT is_active END`
- `chk_organization_bank_accounts_bank_code_format`: `bank_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'`
- `chk_organization_bank_accounts_review_shape`: `(reviewed_at IS NULL) = (review_note IS NULL)`
- `chk_organization_bank_accounts_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_organization_bank_accounts_rejection_reason`: `(status = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_organization_bank_accounts_checked_at`: `(status = 'pending') = (checked_at IS NULL)`

### organization_documents

Business verification uploads (SSM/ROS extracts, letters, ID). Files live in the private `organization-documents` bucket. Files and rows are purged **6 months** after the organization is soft-deleted (`deleted_at`), or **30 days** after if it never published a tournament, or **30 days** after its latest application is rejected (`reviewed_at`), whichever comes first. Sending the application again stops the 30 days.

| column              | data_type           | required / optional                   | usage / purpose                                                       | visibility |
| ------------------- | ------------------- | ------------------------------------- | --------------------------------------------------------------------- | --- |
| `id`                | `uuid`              | required, default `gen_random_uuid()` | Document id.                                                          | private |
| `organization_id`   | `uuid`              | required                              | The organization the document verifies.                               | private |
| `storage_path`      | `text`              | required                              | Path of the file in the bucket.                                       | private |
| `original_filename` | `varchar(255)`      | optional                              | File name as uploaded.                                                | private |
| `uploaded_by`       | `uuid`              | optional                              | Who uploaded it.                                                      | private |
| `created_at`        | `timestamptz`       | required, default `now()`             | When it was uploaded.                                                 | private |

Constraints on `organization_documents`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `uploaded_by` → `users(id)`, on delete set null
- Unique `(storage_path)` (`uq_organization_documents_storage_path`)

### organization_staff

Users who belong to an organization, with their organization role. Exactly one owner per organization with members.

| column            | data_type     | required / optional                | usage / purpose                                      | visibility |
| ----------------- | ------------- | ---------------------------------- | ---------------------------------------------------- | --- |
| `organization_id` | `uuid`        | required                           | The organization.                                    | private |
| `user_id`         | `uuid`        | required                           | The member.                                          | private |
| `role_id`         | `smallint`    | required                           | Their role (organization-scope only).                | private |
| `joined_at`       | `timestamptz` | required, default `now()`          | When they joined.                                    | private |

Constraints on `organization_staff`:

- Primary key: `(organization_id, user_id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `user_id` → `users(id)`, on delete cascade
- Foreign key `role_id` → `roles(id)`, on delete restrict
- `trg_organization_staff_single_owner`: constraint trigger, checked at commit

### organization_invitations

An offer of organization membership sent to an email address; nothing is granted until accepted.

| column            | data_type           | required / optional                   | usage / purpose                                                                      | visibility |
| ----------------- | ------------------- | ------------------------------------- | ------------------------------------------------------------------------------------ | --- |
| `id`              | `uuid`              | required, default `gen_random_uuid()` | Invitation id.                                                                       | private |
| `organization_id` | `uuid`              | required                              | The inviting organization.                                                           | private |
| `email`           | `varchar(255)`      | required                              | Invited address, lower-cased; matched by mailbox.                                    | private |
| `role_id`         | `smallint`          | required                              | Role offered.                                                                        | private |
| `token_hash`      | `char(64)`          | required                              | SHA-256 (hex) of the emailed token. A resend issues a new token and moves `expires_at` forward. | private |
| `status`          | `invitation_status` | required, default `'pending'`         | `pending`, `accepted`, `declined` or `revoked`. Expiry is derived from `expires_at`. | private |
| `invited_by`      | `uuid`              | optional                              | Who sent it.                                                                         | private |
| `sent_at`         | `timestamptz`       | required, default `now()`             | When it was first sent (never changes).                                              | private |
| `expires_at`      | `timestamptz`       | required                              | When it expires (30 days after the last send).                                       | private |
| `responded_at`    | `timestamptz`       | optional                              | When the invitee accepted or declined it.                                            | private |
| `revoked_by`      | `uuid`              | optional                              | Who revoked it.                                                                      | private |
| `revoked_at`      | `timestamptz`       | optional                              | When the organization revoked it.                                                    | private |

Constraints on `organization_invitations`:

- Primary key: `(id)`
- Foreign key `invited_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `revoked_by` → `users(id)`, on delete set null
- Foreign key `role_id` → `roles(id)`, on delete restrict
- Unique `(token_hash)` (`uq_organization_invitations_token_hash`)
- Unique `(organization_id, canonical_email(email))` where `status = 'pending'` (index `uq_organization_invitations_one_pending`)
- `chk_organization_invitations_email_lower`: `email = lower(email)`
- `chk_organization_invitations_expires_after_sent`: `expires_at > sent_at`
- `chk_organization_invitations_responded`: `(status IN ('accepted', 'declined')) = (responded_at IS NOT NULL)`
- `chk_organization_invitations_revoked`: `(status = 'revoked') = (revoked_at IS NOT NULL)`
- `chk_organization_invitations_revoked_by`: `(revoked_by IS NULL) OR (revoked_at IS NOT NULL)`

## Tournaments

### commission_rates

Platform commission schedule (#856), one per pricing plan (#1058). A plan's terms at a moment, a rate and a minimum, come from the latest uncancelled change for that plan effective by then.

- **Commission on a paid entry** is `max(min_cents, floor(amount × rate / 100))`. A free entry pays nothing (`compute_registration_amounts`).
- **Increases need notice.** An increase raises the plan's rate **or** its minimum above the terms in effect now, and must take effect at least 90 days after it's scheduled.
- **A minimum can't be above the lowest paid entry**, `min_paid_entry_cents()` (RM5), so commission never exceeds the fee. `schedule_commission_change` refuses it, and the entry fee CHECKs use the same function.
- **One pending change per plan.** This is enforced by `schedule_commission_change`: "pending" depends on `now()`, so an index can't enforce it.
- **Seed:** `standard` 7% with a 200 sen minimum, and `sports_body` 5% with a 200 sen minimum.
- **The launch promotion is two changes on `standard`:** a reduction to 5% effective at launch, then the increase back to 7% at the promotion's end. Every tournament published before then keeps 5%.

| column         | data_type      | required / optional                   | usage / purpose                                                   | visibility |
| -------------- | -------------- | ------------------------------------- | ----------------------------------------------------------------- | --- |
| `id`           | `smallint`     | generated (identity)                  | Change id; only in platform admins' cancel URL, so not a `uuid`. | private |
| `plan`         | `pricing_plan` | required                              | The plan whose terms this change sets.                            | private |
| `rate`         | `numeric(4,2)` | required                              | Commission percentage, at most 99.99.                             | private |
| `min_cents`    | `integer`      | required                              | Minimum commission per paid entry, in sen.                        | private |
| `effective_at` | `timestamptz`  | required                              | When the rate takes effect.                                       | private |
| `created_by`   | `uuid`         | optional                              | Admin who scheduled it.                                           | private |
| `created_at`   | `timestamptz`  | required, default `clock_timestamp()` | When it was scheduled.                                            | private |
| `cancelled_by` | `uuid`         | optional                              | Who cancelled it.                                                 | private |
| `cancelled_at` | `timestamptz`  | optional                              | When the change was cancelled.                                    | private |

Constraints on `commission_rates`:

- Primary key: `(id)`
- Foreign key `cancelled_by` → `users(id)`, on delete set null
- Foreign key `created_by` → `users(id)`, on delete set null
- `chk_commission_rates_cancelled_by`: `(cancelled_by IS NULL) OR (cancelled_at IS NOT NULL)`
- `chk_commission_rates_rate`: `rate >= 0` (`numeric(4,2)` caps it at 99.99)
- `chk_commission_rates_min_cents`: `min_cents >= 0`

### tournaments

A tournament run by an organization. Drafts may leave fields empty; publishing requires them. Holds only what anyone may read once the tournament is published; the commission terms, who published it, and the payout beneficiary are in [tournament_details](#tournament_details). Entry fees are in [tournament_entry_fees](#tournament_entry_fees).

**Age rules.** The `min_age` and `max_age` restrictions here and the `age_based` fees judge a player's age by `age_cutoff`, which the organizer picks. The date itself isn't stored; it comes from `start_date`. For a U12 event (`max_age` 12) starting 15 July 2026:

| `age_cutoff` | age is judged on | born on or after | meaning |
| --- | --- | --- | --- |
| `january_1` (the FIDE standard, the wizard's default) | 1 Jan 2026 | 1 Jan 2014 | may turn 12 during the year |
| `birthday` | 15 Jul 2026, the start date | 16 Jul 2014 | under 12 on the tournament's first day |
| `december_31` | 31 Dec 2026 | 1 Jan 2015 | under 12 all year |

`min_age` is inclusive: with 50 (50+), a player who is 50 on that date may enter. `max_age` is exclusive, as categories are named, with one exception: on `january_1`, a player who reaches the age that very day still counts as under it, since FIDE asks who reached it *before* 1 January. `meets_age_rule` is the rule. Because the date follows `start_date`, a tournament rescheduled into another year is judged by its new year; players already registered keep their place.

| column                        | data_type                | required / optional                     | usage / purpose                                                                               | visibility |
| ----------------------------- | ------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------- | --- |
| `id`                          | `uuid`                   | required, default `gen_random_uuid()`   | Tournament id.                                                                                | public |
| `organization_id`             | `uuid`                   | required                                | Organizing organization. Deleting the organization deletes its tournaments; one with a registration or any money record can't be deleted (those references restrict), so neither can its organization. Was optional, set NULL on delete. | public |
| `name`                        | `varchar(255)`           | required                                | Tournament name.                                                                              | public |
| `slug`                        | `varchar(255)`           | optional                                | Public URL identity, assigned at publish; NULL for drafts.                                    | public |
| `description`                 | `text`                   | optional                                | Public description.                                                                           | public |
| `venue_name`                  | `varchar(255)`           | optional                                | Venue name.                                                                                   | public |
| `venue_city`                  | `varchar(100)`           | optional                                | Town or city of the venue, as players know it (e.g. Cyberjaya); shown with the state.         | public |
| `venue_state`                 | `varchar(50)`            | optional                                | State/region of the venue.                                                                    | public |
| `venue_country`               | `char(2)`                | required, default `'MY'`                | ISO 3166-1 alpha-2 country of the venue; decides payment rails and currency.                  | public |
| `timezone`                    | `varchar(64)`            | required, default `'Asia/Kuala_Lumpur'` | IANA timezone of the venue; dates and times are read in it.                                   | public |
| `start_date`                  | `date`                   | optional                                | First day of play (calendar date at the venue).                                               | public |
| `end_date`                    | `date`                   | optional                                | Last day of play.                                                                             | public |
| `registration_deadline`       | `timestamptz`            | optional                                | When registration is due to close.                                                            | public |
| `format`                      | `tournament_format`      | optional                                | How players are paired: `swiss`, `round_robin` or `knockout`.                                 | public |
| `rounds`                      | `smallint`               | optional                                | Number of rounds. Unlike `format`, it doesn't lock at the first payment, so an organizer can set it to the turnout. | public |
| `time_control_category`       | `time_control_category`  | optional                                | FIDE rate of play: `classical` (FIDE "standard"), `rapid` or `blitz`; must match the time control (`chk_tournaments_time_control_category`). | public |
| `base_minutes`                | `smallint`               | required, default `0`                   | Time control: base minutes; 0 only while a draft has no time control yet.                     | public |
| `increment_seconds`           | `smallint`               | required, default `0`                   | Time control: increment per move.                                                             | public |
| `delay_seconds`               | `smallint`               | required, default `0`                   | Time control: delay per move.                                                                 | public |
| `is_fide_rated`               | `boolean`                | required, default `false`               | Whether the tournament is FIDE rated.                                                         | public |
| `is_national_rated`           | `boolean`                | required, default `false`               | Whether it is rated by the national federation of `venue_country` (MCF in Malaysia).          | public |
| `max_rating`                  | `smallint`               | optional                                | Rating cap: a player rated above it can't register. The rating is the one the tournament is rated on (FIDE list for `time_control_category` if `is_fide_rated`, else national if `is_national_rated`, else FIDE then national); an unrated player may register. NULL = no cap. | public |
| `min_age`                     | `smallint`               | optional                                | Senior events (50+, 65+): a player must be at least this age by `age_cutoff`. NULL = no floor. | public |
| `max_age`                     | `smallint`               | optional                                | Junior events (U12, U18, …): a player must be under this age by `age_cutoff`, so a U12 event sets 12. NULL = no cap. | public |
| `age_cutoff` | `age_cutoff` | optional | Which date the age rules judge age on: `january_1`, `birthday` or `december_31` (see Age rules above). Required once the tournament or one of its fees has an age rule. | public |
| `nationality`                 | `char(2)`                | optional                                | ISO 3166-1 alpha-2 country a player's nationality must match. NULL = open to all.             | public |
| `gender`                      | `gender`                 | optional                                | Gender a player must be (e.g. `female` for a women's event). NULL = open to all.              | public |
| `max_participants`            | `smallint`               | optional                                | Capacity; `NULL` is no limit.                                                                 | public |
| `status`                      | `tournament_status`      | required, default `'draft'`             | `draft`, `published` or `cancelled`.                                                          | public |
| `published_at`                | `timestamptz`            | optional                                | When it was published.                                                                        | public |
| `registration_closed_at`      | `timestamptz`            | optional                                | Effective registration close; moved earlier when the organizer closes early.                  | public |
| `created_at`                  | `timestamptz`            | required, default `now()`               | When it was created.                                                                          | public |
| `updated_at`                  | `timestamptz`            | required, default `now()`               | Last update.                                                                                  | public |

Constraints on `tournaments`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Unique `(slug)` (index `uq_tournaments_slug`)
- Unique `(lower(name))` where `status = 'published'` (index `uq_tournaments_name_published`): a published name is taken for good, past tournaments included; drafts and cancelled tournaments don't hold one
- `chk_tournaments_dates_order`: `end_date >= start_date`
- `chk_tournaments_published_at`: `(published_at IS NULL) OR ((published_at <= registration_deadline) AND (published_at <= ((start_date)::timestamp AT TIME ZONE timezone)))`
- `chk_tournaments_registration_closed_at`: `(registration_closed_at IS NULL) OR (registration_closed_at <= registration_deadline)`
- `chk_tournaments_registration_deadline`: `registration_deadline < ((start_date + 1)::timestamp AT TIME ZONE timezone)`, so it can fall on the first day
- `trg_tournaments_deadline_before_schedule`: constraint trigger on `tournament_schedules` and `tournaments.registration_deadline`, `start_date`, `timezone` and `status`, checked at commit: a published tournament's `registration_deadline` is at least 1 hour before its first `tournament_schedules.starts_at`, read at the venue
- `chk_tournaments_dates_set`: `(status = 'draft') OR ((start_date IS NOT NULL) AND (end_date IS NOT NULL) AND (registration_deadline IS NOT NULL))`
- `chk_tournaments_draft_published_at`: `(status = 'draft') = (published_at IS NULL)`
- `chk_tournaments_draft_registration_closed_at`: `(status = 'draft') = (registration_closed_at IS NULL)`
- `chk_tournaments_draft_slug`: `(status = 'draft') = (slug IS NULL)`
- `chk_tournaments_format_set`: `(status = 'draft') OR ((format IS NOT NULL) AND (rounds IS NOT NULL) AND (time_control_category IS NOT NULL) AND (base_minutes > 0))`
- `chk_tournaments_max_participants`: `max_participants > 0`
- `chk_tournaments_venue_not_blank`: `((venue_name IS NULL) OR (btrim(venue_name) <> '')) AND ((venue_city IS NULL) OR (btrim(venue_city) <> '')) AND ((venue_state IS NULL) OR (btrim(venue_state) <> ''))`
- `chk_tournaments_venue_set`: `(status = 'draft') OR ((venue_name IS NOT NULL) AND (venue_city IS NOT NULL) AND (venue_state IS NOT NULL))`
- `chk_tournaments_base_minutes`: `base_minutes >= 0`
- `chk_tournaments_time_control_category`: `(time_control_category IS NULL) OR (base_minutes = 0) OR (CASE time_control_category WHEN 'blitz' THEN base_minutes + increment_seconds <= 10 WHEN 'rapid' THEN base_minutes + increment_seconds > 10 AND base_minutes + increment_seconds < 60 WHEN 'classical' THEN base_minutes + increment_seconds >= 60 END)`; FIDE's rule, on the time for 60 moves: base minutes plus 60 × the increment (60 × `increment_seconds` seconds = `increment_seconds` minutes). Blitz is 10 minutes or less, rapid more than 10 and less than 60, classical 60 or more. `delay_seconds` is not counted, as in the FIDE Laws. Drafts are checked too, once both are set
- `chk_tournaments_delay_seconds`: `delay_seconds >= 0`
- `chk_tournaments_increment_seconds`: `increment_seconds >= 0`
- `chk_tournaments_rounds_positive`: `rounds > 0`
- `chk_tournaments_max_rating`: `max_rating > 0`
- `chk_tournaments_max_age`: `max_age > 0`
- `chk_tournaments_min_age`: `min_age > 0`
- `chk_tournaments_age_range`: `min_age < max_age`
- `chk_tournaments_age_cutoff_set`: `((min_age IS NULL) AND (max_age IS NULL)) OR (age_cutoff IS NOT NULL)`; an `age_based` fee needs it too (`trg_tournament_entry_fees_age_cutoff`)
- `chk_tournaments_nationality_iso`: `nationality ~ '^[A-Z]{2}$'`
- `chk_tournaments_venue_country_iso`: `venue_country ~ '^[A-Z]{2}$'`
- `trg_tournaments_has_details`: constraint trigger, checked at commit: every tournament has a `tournament_details` row

### tournament_details

The private part of a tournament, one row per tournament, written in the same transaction as the `tournaments` row (creating a draft). Its columns were on `tournaments` and readable by anyone once the tournament was published. Readable by the organizing organization's staff with `tournament.read`, the nominated beneficiary organization's staff with `payout.beneficiary.respond` (to accept or decline the nomination; they also see the commission terms the payout is computed from), and platform admins with `platform.tournament.read`. Written server-side only: `fix_tournament_commission_rate` fixes the commission terms when the tournament leaves draft, publishing sets `published_by`, and `nominate_payout_beneficiary` / `accept_payout_nomination` set the beneficiary.

| column                        | data_type      | required / optional | usage / purpose                                                                                     | visibility |
| ----------------------------- | -------------- | ------------------- | --------------------------------------------------------------------------------------------------- | --- |
| `tournament_id`               | `uuid`         | required            | The tournament.                                                                                     | private |
| `commission_rate`             | `numeric(4,2)` | optional            | Platform commission (%) fixed when the tournament leaves draft, at most 99.99; NULL while a draft.  | private |
| `commission_min_cents`        | `integer`      | optional            | Minimum commission per paid entry (sen), fixed with `commission_rate`; NULL while a draft.          | private |
| `published_by`                | `uuid`         | optional            | Who published it.                                                                                   | private |
| `beneficiary_organization_id` | `uuid`         | optional            | Another approved organization nominated to receive the payout; NULL again if that organization is deleted, and the payout goes to the organizing organization. | private |
| `beneficiary_accepted_at`     | `timestamptz`  | optional            | When the beneficiary accepted the nomination; kept if the beneficiary organization is later deleted. | private |

Constraints on `tournament_details`:

- Primary key: `(tournament_id)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Foreign key `beneficiary_organization_id` → `organizations(id)`, on delete set null
- Foreign key `published_by` → `users(id)`, on delete set null
- `chk_tournament_details_commission_rate`: `commission_rate >= 0` (`numeric(4,2)` caps it at 99.99)
- `chk_tournament_details_commission_min_cents`: `commission_min_cents >= 0`
- `chk_tournament_details_commission_shape`: `(commission_rate IS NULL) = (commission_min_cents IS NULL)`
- `trg_tournament_details_commission_fixed`: constraint trigger on `tournament_details` and `tournaments.status`, checked at commit: `commission_rate IS NULL` exactly when the tournament is a draft
- `trg_tournament_details_published_by`: constraint trigger, checked at commit: `published_by` is set only once `tournaments.published_at` is
- Not a CHECK (it needs to read `tournaments`): `beneficiary_organization_id <> tournaments.organization_id`; enforced by a trigger

### tournament_entry_fees

A tournament's entry fees, one row per fee: the `standard` fee anyone eligible pays, plus optional fees with their own price for the players who qualify (titled players, a rating band, an age band, a nationality, OKU players). A fee has one kind of condition, its tier's; kinds aren't combined. Replaces the `tournaments.entry_fees` jsonb. Several fees may share a tier with different conditions, e.g. `titled_players` GM and IM free plus `titled_players` FM and CM RM5, or `age_based` U12 RM20 plus U18 RM30; only `standard` and `oku`, which have no condition columns, are one per tournament. A fee's conditions are its columns and apply to that fee only; conditions may overlap between fees. A player pays one fee they qualify for, on top of meeting the tournament's restrictions (`tournaments.max_rating`, `min_age`, `max_age`, `nationality`, `gender`).

- **Written only by `replace_tournament_entry_fees`**, which saves the whole set at once (like `replace_tournament_schedule`). It numbers the fees 1, 2, 3, … in the order given, so a fee's `id` is its number within the tournament, and it refuses once any registration references one of the tournament's fees; from then on they don't change, except that an approved reschedule moves every `early_bird_until` and `late_from` by the shift (`review_tournament_reschedule`, was `shift_entry_fee_validity`).
- **Checkout prices from this table.** `start_checkout` takes each participant's fee id (with the tournament, the fee's key), reads `amount_cents` here and checks the fee's conditions itself, instead of trusting the amount and tier the route sends (today it only checks the tier is an enum value).
- **Each tier has its own early bird and late fee**, both optional. The price of a tier is its `amount_cents`, minus its `early_bird_discount_cents` before its `early_bird_until`, or plus its `late_fee_cents` from its `late_from` until registration closes; in between it is `amount_cents`. A free tier has neither, so it stays free in every period. The price is fixed when the checkout starts. So a payment's period follows from its `gross_amount_cents` against the tier's `amount_cents` (lower = early bird, higher = late), with no column for it.
- **Rating and age are judged as for the restrictions:** the rating the tournament is rated on, age by `tournaments.age_cutoff`, `min_age` inclusive and `max_age` exclusive (see Age rules under [tournaments](#tournaments)). An unrated player (no rating on that list) qualifies for a `rating_based` tier with only `max_rating`, not for one with `min_rating`. `oku` has no condition columns: it is for a player whose OKU card is approved (`oku_verified`). There is no fee for unrated players; the standard fee is what a player who qualifies for nothing else pays.
- **Conditions are checked on drafts too**, like the RM5 minimum: a tier can't be saved without the condition that defines it.

| column          | data_type               | required / optional       | usage / purpose                                                                                 | visibility |
| --------------- | ----------------------- | ------------------------- | ----------------------------------------------------------------------------------------------- | --- |
| `id`            | `smallint`              | required                  | Fee number within the tournament, from 1, set by `replace_tournament_entry_fees`; per tournament, so it reveals nothing about other tournaments, and not a `uuid`. | public |
| `tournament_id` | `uuid`                  | required                  | The tournament.                                                                                 | public |
| `tier`          | `entry_fee_tier`        | required                  | `standard`, `titled_players`, `rating_based`, `age_based`, `nationality` or `oku`.                         | public |
| `amount_cents`  | `integer`               | required                  | The fee in sen: free (0) or at least RM5 (500).                                                 | public |
| `titles`        | `chess_title[]`         | optional                  | `titled_players` only: the titles that qualify.                                                 | public |
| `min_rating`    | `smallint`              | optional                  | `rating_based` only: lowest rating that qualifies.                                              | public |
| `max_rating`    | `smallint`              | optional                  | `rating_based` only: highest rating that qualifies.                                             | public |
| `min_age`       | `smallint`              | optional                  | `age_based` only: the player is at least this age by `tournaments.age_cutoff`.             | public |
| `max_age`       | `smallint`              | optional                  | `age_based` only: the player is under this age by `tournaments.age_cutoff` (12 = U12).     | public |
| `nationality`   | `char(2)`               | optional                  | `nationality` only: the ISO alpha-2 country the player holds.                                   | public |
| `early_bird_until`          | `timestamptz` | optional | End of this tier's early-bird period (the date and time the organizer sets, at the venue); NULL = no early bird. | public |
| `early_bird_discount_cents` | `integer`     | optional | Early-bird discount in sen, taken off `amount_cents` until `early_bird_until`.                        | public |
| `late_from`                 | `timestamptz` | optional | Start of this tier's late period, 24 to 72 hours before the registration deadline (further once it has started and the deadline moved); NULL = no late fee.                 | public |
| `late_fee_cents`            | `integer`     | optional | Late fee in sen, added to `amount_cents` from `late_from` until registration closes.                 | public |
| `created_at`    | `timestamptz`           | required, default `now()` | When it was saved.                                                                              | public |

Constraints on `tournament_entry_fees`:

- Primary key: `(tournament_id, id)`: the target of the fee foreign keys from `registrations` and `payments`
- Unique `(tournament_id, tier)` where `tier IN ('standard', 'oku')` (index `uq_tournament_entry_fees_one_unconditioned`): one `standard` and at most one `oku` fee per tournament
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- `chk_tournament_entry_fees_id`: `id >= 1`
- `chk_tournament_entry_fees_amount`: `(amount_cents = 0) OR (amount_cents >= min_paid_entry_cents())`; replaces the jsonpath `chk_tournaments_entry_fee_minimum`
- `chk_tournament_entry_fees_titles`: `(tier = 'titled_players') = (COALESCE(cardinality(titles), 0) > 0)`
- `chk_tournament_entry_fees_rating`: `(tier = 'rating_based') = ((min_rating IS NOT NULL) OR (max_rating IS NOT NULL))`
- `chk_tournament_entry_fees_rating_range`: `(min_rating > 0) AND (max_rating > 0) AND (min_rating <= max_rating)`
- `chk_tournament_entry_fees_age`: `(tier = 'age_based') = ((min_age IS NOT NULL) OR (max_age IS NOT NULL))`
- `chk_tournament_entry_fees_age_range`: `(min_age >= 0) AND (max_age > 0) AND (min_age < max_age)`
- `chk_tournament_entry_fees_nationality`: `(tier = 'nationality') = (nationality IS NOT NULL)`
- `chk_tournament_entry_fees_nationality_iso`: `nationality ~ '^[A-Z]{2}$'`
- `chk_tournament_entry_fees_early_bird_shape`: `(early_bird_until IS NULL) = (early_bird_discount_cents IS NULL)`
- `chk_tournament_entry_fees_early_bird_discount`: `(early_bird_discount_cents IS NULL) OR ((early_bird_discount_cents > 0) AND (amount_cents - early_bird_discount_cents >= min_paid_entry_cents()))`; the discounted fee is still at least RM5, so a free tier has no early bird
- `chk_tournament_entry_fees_late_fee_shape`: `(late_from IS NULL) = (late_fee_cents IS NULL)`
- `chk_tournament_entry_fees_late_fee`: `(late_fee_cents IS NULL) OR ((late_fee_cents > 0) AND (amount_cents > 0))`; a free tier has no late fee
- `chk_tournament_entry_fees_periods_order`: `early_bird_until <= late_from`
- `trg_tournament_entry_fees_standard`: constraint trigger on `tournament_entry_fees` and `tournaments.status`, checked at commit: every tournament that isn't a draft has a `standard` fee
- `trg_tournament_entry_fees_periods`: constraint trigger on `tournament_entry_fees` and `tournaments.registration_deadline`, checked at commit: `early_bird_until <= registration_deadline`, and `late_from` is 24 to 72 hours before `registration_deadline`. Not CHECKs, because they read `tournaments`. Moving the deadline moves every `late_from` by the same amount (`shift_tournament_late_fees`), except one that has started on a published tournament, which stays and may then be over 72 hours before the deadline
- `trg_tournament_entry_fees_age_cutoff`: constraint trigger on `tournament_entry_fees` and `tournaments.age_cutoff`, checked at commit: a tournament with an `age_based` fee has an `age_cutoff`

### tournament_schedules

A tournament's agenda (#524), one row per item (was `tournament_schedule_items`). Times are wall-clock times at the venue (`timestamp`, was `timestamptz`), read in `tournaments.timezone`: "Round 1 at 09:00" stays 09:00 if the tournament's timezone is corrected, and an instant, where one is needed (reminders, comparisons with `now()`), is `starts_at AT TIME ZONE tournaments.timezone`. Written only by `replace_tournament_schedule`, which the edit route calls through `update_tournament`.

| column          | data_type      | required / optional       | usage / purpose             | visibility |
| --------------- | -------------- | ------------------------- | --------------------------- | --- |
| `tournament_id` | `uuid`         | required                  | The tournament.             | public |
| `title`         | `varchar(120)` | required                  | Item title, e.g. "Round 1". | public |
| `starts_at`     | `timestamp`    | required                  | Start, in the venue's local time (`tournaments.timezone`); no time zone stored. | public |
| `ends_at`       | `timestamp`    | required                  | End, in the venue's local time.                                                 | public |
| `sort_order`    | `smallint`     | required                  | Position in the agenda, ascending: the lowest value (from 0) is shown first. | public |
| `created_at`    | `timestamptz`  | required, default `now()` | When it was created.        | public |

Constraints on `tournament_schedules`:

- Primary key: `(tournament_id, sort_order)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- `chk_tournament_schedules_order`: `ends_at >= starts_at`
- `chk_tournament_schedules_sort_order`: `sort_order >= 0`
- `chk_tournament_schedules_title`: `btrim(title) <> ''`
- `trg_tournament_schedules_dates`: constraint trigger on `tournament_schedules` and on `tournaments.start_date`, `end_date` and `status`, checked at commit: every item of a published tournament is inside its dates (`SCHEDULE_OUTSIDE_DATES`). A draft is checked when it is published

### tournament_cancellation_requests

An organizer's request to cancel a published tournament; an admin approves it, which cancels and refunds.

| column             | data_type         | required / optional                   | usage / purpose                      | visibility |
| ------------------ | ----------------- | ------------------------------------- | ------------------------------------ | --- |
| `id`               | `integer`         | generated (identity)                  | Request id; only in platform admins' review URL, so not a `uuid`. | private |
| `tournament_id`    | `uuid`            | required                              | The tournament.                      | private |
| `requested_by`     | `uuid`            | optional                              | Organizer who asked.                 | private |
| `requested_at`     | `timestamptz`     | required, default `now()`             | When it was filed (was `created_at`).                   | private |
| `reason`           | `text`            | required                              | Organizer's reason.                  | private |
| `reviewed_by`      | `uuid`            | optional                              | Admin who decided.                   | private |
| `reviewed_at`      | `timestamptz`     | optional                              | When it was decided.                 | private |
| `review_note`      | `text`            | optional                              | Admin's note on the decision; required on rejection. | private |
| `status`           | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected`. | private |

Constraints on `tournament_cancellation_requests`:

- Primary key: `(id)`
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Unique `(tournament_id)` where `status IN ('pending', 'approved')` (index `uq_tournament_cancellation_requests_not_rejected`, was `_one_pending`): a tournament has at most one request that isn't rejected, so no new request while one is pending or once one is approved
- `chk_tournament_cancellation_requests_reason`: `btrim(reason) <> ''`
- `chk_tournament_cancellation_requests_review_note`: `((status <> 'rejected') OR (review_note IS NOT NULL)) AND ((status <> 'pending') OR (review_note IS NULL))`
- `chk_tournament_cancellation_requests_review_shape`: `(status <> 'pending') = (reviewed_at IS NOT NULL)`
- `chk_tournament_cancellation_requests_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= requested_at)`
- `chk_tournament_cancellation_requests_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`

### tournament_reschedule_requests

An organizer's request to move a paid tournament's dates (#592); approval opens a keep-or-refund choice for players.

| column             | data_type         | required / optional                   | usage / purpose                             | visibility |
| ------------------ | ----------------- | ------------------------------------- | ------------------------------------------- | --- |
| `id`               | `integer`         | generated (identity)                  | Request id; only in platform admins' review URL, so not a `uuid`; players answer through their registration. | private |
| `tournament_id`    | `uuid`            | required                              | The tournament.                             | private |
| `old_start_date`   | `date`            | required                              | Original first day.                         | private |
| `old_end_date`     | `date`            | required                              | Original last day.                          | private |
| `new_start_date`   | `date`            | required                              | Requested first day.                        | private |
| `new_end_date`     | `date`            | required                              | Requested last day.                         | private |
| `requested_by`     | `uuid`            | optional                              | Organizer who asked.                        | private |
| `requested_at`     | `timestamptz`     | required, default `now()`             | When it was filed (was `created_at`).                          | private |
| `reason`           | `text`            | required                              | Why the dates move.                         | private |
| `reviewed_by`      | `uuid`            | optional                              | Admin who decided.                          | private |
| `reviewed_at`      | `timestamptz`     | optional                              | When it was decided.                        | private |
| `review_note`      | `text`            | optional                              | Admin's note on the decision; required on rejection. | private |
| `choice_deadline`  | `timestamptz`     | optional                              | When players' keep-or-refund choice closes. | private |
| `status`           | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected`.        | private |

Constraints on `tournament_reschedule_requests`:

- Primary key: `(id)`
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Unique `(tournament_id)` where `status IN ('pending', 'approved')` (index `uq_tournament_reschedule_requests_not_rejected`, was `_one_pending`): a tournament has at most one request that isn't rejected, so no new request while one is pending, and a tournament is rescheduled at most once
- `chk_tournament_reschedule_requests_choice_deadline`: `(status = 'approved') = (choice_deadline IS NOT NULL)`
- `chk_tournament_reschedule_requests_moves`: `(new_start_date <> old_start_date) OR (new_end_date <> old_end_date)`
- `chk_tournament_reschedule_requests_new_dates_order`: `new_end_date >= new_start_date`
- `chk_tournament_reschedule_requests_old_dates_order`: `old_end_date >= old_start_date`
- `chk_tournament_reschedule_requests_reason`: `btrim(reason) <> ''`
- `chk_tournament_reschedule_requests_review_note`: `((status <> 'rejected') OR (review_note IS NOT NULL)) AND ((status <> 'pending') OR (review_note IS NULL))`
- `chk_tournament_reschedule_requests_review_shape`: `(status = 'pending') = (reviewed_at IS NULL)`
- `chk_tournament_reschedule_requests_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= requested_at)`
- `chk_tournament_reschedule_requests_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`

### tournament_request_reminders

Reminder emails to platform admins about a cancellation or new-dates request still waiting for review (#1186), one row per request and reminder, so each goes out once. `three_days` is due from 3 days before the start and `one_day` on the day before, by the date at the venue; a request filed on or after that day skips it. Written only by `claim_tournament_request_reminders`.

| column                    | data_type                           | required / optional       | usage / purpose                       | visibility |
| ------------------------- | ----------------------------------- | ------------------------- | ------------------------------------- | --- |
| `id`                      | `integer`                           | generated (identity)      | Reminder id.                          | private |
| `cancellation_request_id` | `integer`                           | optional                  | The cancellation request.             | private |
| `reschedule_request_id`   | `integer`                           | optional                  | The new-dates request.                | private |
| `stage`                   | `tournament_request_reminder_stage` | required                  | `three_days` or `one_day`.            | private |
| `sent_at`                 | `timestamptz`                       | required, default `now()` | When it was recorded/sent.            | private |

Constraints on `tournament_request_reminders`:

- Primary key: `(id)`
- Foreign key `cancellation_request_id` → `tournament_cancellation_requests(id)`, on delete cascade
- Foreign key `reschedule_request_id` → `tournament_reschedule_requests(id)`, on delete cascade
- Unique `(cancellation_request_id, stage)` (index `uq_tournament_request_reminders_cancellation`) and `(reschedule_request_id, stage)` (index `uq_tournament_request_reminders_reschedule`)
- `chk_tournament_request_reminders_one_request`: `num_nonnulls(cancellation_request_id, reschedule_request_id) = 1`

### tournament_reschedule_responses

Each confirmed player's response to an approved reschedule (#592), was `tournament_reschedule_choices`. No answer counts as keep.

| column            | data_type           | required / optional | usage / purpose                           | visibility |
| ----------------- | ------------------- | ------------------- | ----------------------------------------- | --- |
| `request_id`      | `integer`           | required            | The reschedule request.                   | private |
| `registration_id` | `uuid`              | required            | The player's registration.                | private |
| `choice`          | `reschedule_choice` | optional            | `keep` or `refund`; NULL = no answer yet. | private |
| `responded_by`    | `uuid`              | optional            | Who answered: the checkout's payer (#1259); was `chosen_by`. | private |
| `responded_at`    | `timestamptz`       | optional            | When they answered; was `chosen_at`.      | private |
| `refund_id`       | `integer`           | optional            | The refund queued for a `refund` choice.  | private |

Constraints on `tournament_reschedule_responses`:

- Primary key: `(request_id, registration_id)`
- Foreign key `responded_by` → `users(id)`, on delete set null
- Foreign key `refund_id` → `refunds(id)`, on delete restrict
- Foreign key `registration_id` → `registrations(id)`, on delete restrict
- Foreign key `request_id` → `tournament_reschedule_requests(id)`, on delete cascade
- `chk_tournament_reschedule_responses_responded_by`: `(responded_by IS NULL) OR (responded_at IS NOT NULL)`
- `chk_tournament_reschedule_responses_refund`: `(NOT (choice IS DISTINCT FROM 'refund')) = (refund_id IS NOT NULL)`
- `chk_tournament_reschedule_responses_shape`: `(choice IS NULL) = (responded_at IS NULL)`

### registrations

A player's place in a tournament, and its payment state.

- **`status` says what can happen next; `cancellation_reason` says why it stopped.**
  - `pending_payment`: a checkout attempt is open, and the registration holds a seat until the attempt's `due_at`.
  - `confirmed`: paid. It stays `confirmed` if the tournament is cancelled; the money going back is on `refunds`.
  - `cancelled`: the payment didn't complete, for the reason in `cancellation_reason` (was `failed_payment` and `cancelled_payment`). It holds no seat. A new checkout reuses the row and moves it back to `pending_payment`; after `payment_expired` the payment is left pending, so a late `paid` webhook can still confirm it.
  - `withdrawn`: the player took the refund after a reschedule. Final: `guard_withdrawn_registration` refuses any change, so the player can't register again.
- **Entry order is `confirmed_at`, earliest first.** The organizer's roster, the public participant list and the participant export list confirmed registrations by when they were paid, not by `created_at` (today they sort by `registered_at`, the first checkout attempt, so a player who gave up and paid days later came before players who paid earlier). One checkout confirms its whole cart in one transaction, so its lines share a `confirmed_at`; ties break by `created_at`, then `id`, so the order is stable. The roster and the export show `confirmed_at` as the registration date, and `created_at` until the player has paid.
- **`confirmed` means paid, not "will play".** A tournament's cancellation is recorded once, on `tournaments.status`, not copied onto its registrations; a player's own withdrawal is on the registration. So whether a player will play also depends on `tournaments.status`: a read that means "will play" (reminders, upcoming lists, pairings, exports) goes through the `active_registrations` view, or checks the tournament itself. A player whose fee was charged back also stays `confirmed` but isn't eligible to play: `charged_back_registrations` lists them.

| column                | data_type                          | required / optional                   | usage / purpose                                                                       | visibility |
| --------------------- | ---------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------- | --- |
| `id`                  | `uuid`                             | required, default `gen_random_uuid()` | Registration id.                                                                      | private |
| `tournament_id`       | `uuid`                             | required                              | The tournament.                                                                       | public: confirmed rows, as the participant list |
| `player_id`           | `uuid`                             | optional                              | The participant.                                                                      | public: confirmed rows, as the participant list |
| `entry_fee_id`        | `smallint`                         | required                              | The fee (`tournament_entry_fees`) of the current payment attempt (history is on `payments.entry_fee_id`); was `fee_tier`. | private |
| `status`              | `registration_status`              | required, default `'pending_payment'` | `pending_payment`, `confirmed`, `cancelled` or `withdrawn`.                           | public: confirmed rows, as the participant list |
| `created_at`          | `timestamptz`                      | required, default `now()`             | When the row was created, at the player's first checkout (was `registered_at`). A retry reuses the row and leaves it unchanged; the paying attempt's start is its `checkout_attempts.created_at`. | private |
| `confirmed_at`        | `timestamptz`                      | optional                              | When payment was confirmed.                                                           | private |
| `cancelled_at`        | `timestamptz`                      | optional                              | When it was cancelled, or when the player withdrew after a reschedule.                | private |
| `cancellation_reason` | `registration_cancellation_reason` | optional                              | Why a `cancelled` registration stopped: `payment_failed`, `payment_expired` or `checkout_superseded`. | private |
| `current_payment_id`  | `bigint`                           | optional                              | The entry-fee line (`payments`) of the live payment attempt.                          | private |

Constraints on `registrations`:

- Primary key: `(id)`
- Foreign key `current_payment_id` → `payments(id)`, on delete restrict
- Foreign key `player_id` → `players(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Foreign key `(tournament_id, entry_fee_id)` → `tournament_entry_fees(tournament_id, id)`, on delete restrict: the fee must be the same tournament's
- Unique `(player_id, tournament_id)` (`uq_registrations_player_tournament`)
- `chk_registrations_cancelled_at`: `(cancelled_at IS NULL) OR (cancelled_at >= created_at)`
- `chk_registrations_cancelled_fields_consistent`: `(status IN ('cancelled', 'withdrawn')) = (cancelled_at IS NOT NULL)`
- `chk_registrations_confirmed_at`: `(confirmed_at IS NULL) OR (confirmed_at >= created_at)`
- `chk_registrations_cancellation_reason`: `(status = 'cancelled') = (cancellation_reason IS NOT NULL)`
- `chk_registrations_confirmed_shape`: `(status IN ('confirmed', 'withdrawn')) = (confirmed_at IS NOT NULL)`

## Money

### checkout_attempts

One CHIP purchase covering one or more registrations in one tournament (#506). Line items are `payments` rows; once paid, the money it brought in is one `checkout` entry on `ledger`.

| column              | data_type        | required / optional                   | usage / purpose                                | visibility |
| ------------------- | ---------------- | ------------------------------------- | ---------------------------------------------- | --- |
| `id`                | `uuid`           | required, default `gen_random_uuid()` | Attempt id.                                    | private |
| `tournament_id`     | `uuid`           | required                              | The tournament.                                | private |
| `payer_user_id`     | `uuid`           | optional                              | Who started the attempt and whose money it is. On a `paid` attempt, kept until the payer's latest paid attempt is 7 years old (financial record keeping), so the payer's account can't be hard-deleted before then. NULL once the account deletion has unlinked it: at once on an attempt that was never paid, by the retention purge on a paid one. | private |
| `status`            | `payment_status` | required, default `'pending'`         | `pending`, `paid` or `failed`.                 | private |
| `total_gross_cents` | `integer`        | required                              | Total charged, in cents.                       | private |
| `currency`          | `char(3)`        | required, default `'MYR'`             | ISO 4217 currency code.                        | private |
| `gateway_transaction_id`  | `varchar(255)`   | optional                              | CHIP purchase id.                              | private |
| `checkout_url`      | `text`           | optional                              | CHIP checkout link.                            | private |
| `payment_method`    | `varchar(50)`    | optional                              | CHIP's payment method code as reported (`fpx`, `fpx_b2b1`, `dnqr`, …). Text, not an enum, so switching a method on for the CHIP brand needs no schema change. | private |
| `due_at`            | `timestamptz`    | required                              | When the payment window (seat hold) ends.      | private |
| `paid_at`           | `timestamptz`    | optional                              | When it was paid.                              | private |
| `created_at`        | `timestamptz`    | required, default `now()`             | When the attempt started.                      | private |

Constraints on `checkout_attempts`:

- Primary key: `(id)`
- Foreign key `payer_user_id` → `users(id)`, on delete restrict: a payer's transaction records are kept for 7 years, so deleting the account can't erase who paid. Account deletion sets it NULL itself before deleting: on attempts that were never paid when it runs, and on paid attempts once the payer's latest paid attempt is 7 years old
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(gateway_transaction_id)` where `gateway_transaction_id IS NOT NULL` (index `uq_checkout_attempts_gateway_transaction`)
- `chk_checkout_attempts_total_gross_cents`: `total_gross_cents >= 0`
- `chk_checkout_attempts_currency`: `currency ~ '^[A-Z]{3}$'`
- `chk_checkout_attempts_paid_at`: `(status = 'paid') = (paid_at IS NOT NULL)`

### payments

An entry-fee line: one row per participant in a checkout attempt (#506), with the fee charged and its commission split. Only money paid to the platform for entries is here; every movement of money into or out of the platform's account, this included, is on [ledger](#ledger). Was the whole money ledger: refund, payout, chargeback and adjustment rows, and the `type`, `chargeback_id` and `manual_reference` columns that served them, move to `ledger`. `user_id`, `currency` and `payment_method` are dropped (the checkout attempt has them, the same for every line), and so are `status`, `paid_at` and `created_at`: a line has no state of its own. CHIP settles the whole purchase, so `settle_checkout_attempt` and the failure, superseded and free-cart paths change only the attempt, and a paid line is a line of a `paid` checkout attempt; a refund or chargeback never changes a line, it adds `refunds` and `ledger` rows, and so is `organization_id` (the tournament has it, and `ledger` keeps it for every movement). Prize money never passes through the platform: organizers pay winners directly.

| column                | data_type               | required / optional                   | usage / purpose                                                            | visibility |
| --------------------- | ----------------------- | ------------------------------------- | -------------------------------------------------------------------------- | --- |
| `id`                  | `bigint`                | generated (identity)                  | Line id (server-only identity): no URL or response carries it, so not a `uuid`. | private |
| `checkout_attempt_id` | `uuid`                  | required                              | The purchase the line belongs to; its status, payer, currency, payment method and times are on the attempt. | private |
| `registration_id`     | `uuid`                  | required                              | The registration paid for.                                                 | private |
| `tournament_id`       | `uuid`                  | required                              | The tournament, kept for the same-tournament fee foreign key.              | private |
| `entry_fee_id`        | `smallint`              | required                              | The fee charged (`tournament_entry_fees`); was `fee_tier`.                 | private |
| `gross_amount_cents`  | `integer`               | required                              | What the payer pays for this line.                                         | private |
| `platform_fee_cents`  | `integer`               | required                              | Platform commission, borne by the organizer: `compute_registration_amounts` at the tournament's fixed `commission_rate` and `commission_min_cents` (`tournament_details`). | private |
| `net_amount_cents`    | `integer`               | required                              | What the organizer nets (gross − fee).                                     | private |

Constraints on `payments`:

- Primary key: `(id)`
- Foreign key `checkout_attempt_id` → `checkout_attempts(id)`, on delete restrict
- Foreign key `registration_id` → `registrations(id)`, on delete restrict
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Foreign key `(tournament_id, entry_fee_id)` → `tournament_entry_fees(tournament_id, id)`, on delete restrict: the fee must be the same tournament's
- Unique `(id, registration_id)` (index `uq_payments_id_registration`): the target of the same-registration foreign key from `refunds`
- `chk_payments_net_amount`: `net_amount_cents = (gross_amount_cents - platform_fee_cents)`
- Dropped with the columns they checked: `chk_payments_paid_at`, `uq_payments_paid_refund_per_registration` (a refund books once through `uq_ledger_refund`), `chk_payments_chargeback_payment_link`, `chk_payments_adjustment_shape`, `chk_payments_currency`, `chk_payments_entry_fee`, `chk_payments_manual_reference`, `chk_payments_manual_reference_not_blank`, `chk_payments_registration_link`, `chk_payments_registration_payment_attempt`

### refunds

A refund of a registration's fee, or part of it (cancellation, reschedule, charged too much, or done in the CHIP dashboard). Its state is on the [checkout_refunds](#checkout_refunds) row it is part of.

- **Nobody requests a refund; an event queues it**, except an `overcharged` one, which a platform admin makes (`created_by`, #1281). `requested_by` is dropped, and `requested_at` is now `created_at`. Who caused a refund is already on its source: the admin who approved a cancellation is `tournament_cancellation_requests.reviewed_by`, and whoever chose a refund after a reschedule (the checkout's payer, #1259) is `tournament_reschedule_responses.responded_by`, which points here through `refund_id`. A refund for a payment that landed after the cancellation, or one made in the CHIP dashboard, has no person behind it (today `requested_by` is NULL for both).
- **The platform shares the loss.** The organizer gives back their share of the refund, and the platform gives back its commission on it (`ledger.platform_fee_cents`) and absorbs the cost of making the refund. So after a cancellation the organizer owes back only what they were paid out beyond their remaining share: `tournament_payout_summary.net_payout_cents` below zero, which `adjustment` entries on `ledger` pay down.
- **A refund is pinned to the line it refunds.** `payment_id` is set when the refund is queued, to the registration's `current_payment_id` at that moment: the paid entry-fee line. Firing takes the CHIP purchase from that line's checkout attempt, and settling books the `ledger` entry against that same line, so a later change to `registrations.current_payment_id` can't send the refund to another purchase. Today the line is looked up again through `current_payment_id` every time, and `refunds.payment_id` is something else: the mirrored `type='refund'` `payments` row written at settlement.
- **A line can have several refunds, up to what was paid** (#1281, [ADR 0046](../adr/0046-refund-part-of-a-fee.md)). `amount_cents` is each one's share. Left out, it is what is left of the line, and the refund is skipped when nothing is, so queueing the same refund twice does nothing. The `ledger` entry books it as a negative amount.

| column                | data_type       | required / optional                   | usage / purpose                                                       | visibility |
| --------------------- | --------------- | ------------------------------------- | --------------------------------------------------------------------- | --- |
| `id`                  | `integer`       | generated (identity)                  | Refund id; no URL carries it, so not a `uuid`. | private |
| `registration_id`     | `uuid`          | required                              | The refunded registration.                                            | private |
| `payment_id`          | `bigint`        | required                              | The entry-fee line refunded (`payments`), fixed when the refund is queued. Was the mirrored `type='refund'` `payments` row, set at settlement. | private |
| `amount_cents`        | `integer`       | required                              | How much goes back, in sen (#1281). Set by `trg_refunds_amount` to what is left of the line when left out. | private |
| `reason`              | `refund_reason` | required                              | `tournament_cancelled`, `tournament_rescheduled`, `gateway_dashboard`, `duplicate_payment` (#1006) or `overcharged` (#1281). | private |
| `note`                | `text`          | optional                              | `overcharged` only: the admin's reason, which the payer, the player and the organizer see. | private |
| `created_by`          | `uuid`          | optional                              | The admin who made an `overcharged` refund. | private |
| `created_at`          | `timestamptz`   | required, default `now()`             | When the refund was queued (was `requested_at`).                      | private |
| `checkout_refund_id`  | `integer`       | required                              | The CHIP refund it is part of (`checkout_refunds`, #1258). Set by `trg_refunds_attach` when left out. | private |

Constraints on `refunds`:

- Primary key: `(id)`
- Foreign key `registration_id` → `registrations(id)`, on delete restrict
- Foreign key `(payment_id, registration_id)` → `payments(id, registration_id)`, on delete restrict: the line must be the refunded registration's
- Foreign key `checkout_refund_id` → `checkout_refunds(id)`, on delete restrict
- Foreign key `created_by` → `users(id)`, on delete set null
- `chk_refunds_amount`: `amount_cents > 0`
- `chk_refunds_note`: a `note` of 1 to 300 characters, exactly when the reason is `overcharged`
- `trg_refunds_amount`: before insert, and on update of `amount_cents` or `payment_id`: locks the checkout, fills in a missing amount, and refuses a line's refunds adding up to more than its `gross_amount_cents` (`REFUND_EXCEEDS_PAYMENT`)
- `trg_refunds_attach`: before insert, when `checkout_refund_id` is NULL: joins the checkout's refund that hasn't been sent, or opens one
- `trg_refunds_line`: trigger on insert and on update of `payment_id` or `checkout_refund_id`: the `checkout_refunds` row is for the line's own checkout (`REFUND_WRONG_CHECKOUT`), the line's checkout attempt is `paid` and its `gross_amount_cents > 0`, so a refund only returns money that came in
- `trg_refunds_booked`: constraint trigger on `refunds`, `checkout_refunds` and `ledger`, checked at commit: `checkout_refunds.processed_at` is set exactly when a `refund` entry on `ledger` points at the refund, and that entry's `payment_id` and amount are the refund's and its `created_at` equals `processed_at` (both are when the money went back, so they can't drift); replaces `chk_refunds_settled_shape` (the ledger entry points at the refund now, not the refund at a mirrored `payments` row)

### checkout_refunds

The refund we ask CHIP for (#1258, [ADR 0044](../adr/0044-one-chip-refund-per-checkout.md)): one per checkout, for every player it refunds, with a `refunds` row for each. It settles or fails as a whole. State is derived from the timestamps. A checkout can have several over time: a refund queued after the last one was sent opens a new one.

- **The amount isn't stored.** `claim_refund_fire` adds up the lines when it is sent. A line charged back since it was queued is moved to a `checkout_refunds` row of its own, unsent.

| column                | data_type      | required / optional       | usage / purpose                                                       | visibility |
| --------------------- | -------------- | ------------------------- | --------------------------------------------------------------------- | --- |
| `id`                  | `integer`      | generated (identity)      | Only in platform admins' refund URL (CHIP has its own `gateway_refund_id`), so not a `uuid`. | private |
| `checkout_attempt_id` | `uuid`         | required                  | The checkout refunded.                                                | private |
| `created_at`          | `timestamptz`  | required, default `now()` | When its first refund was queued.                                     | private |
| `last_fired_at`       | `timestamptz`  | optional                  | When the app last asked CHIP for it.                                  | private |
| `gateway_refund_id`      | `varchar(255)` | optional                  | CHIP refund id.                                                       | private |
| `failed_at`           | `timestamptz`  | optional                  | When CHIP first reported a failure (kept after a retry).              | private |
| `processed_at`        | `timestamptz`  | optional                  | When the money went back (settled); the same instant as its `refund` entries' `ledger.created_at`, kept here so "still owed" reads don't join `ledger`. | private |

Constraints on `checkout_refunds`:

- Primary key: `(id)`
- Foreign key `checkout_attempt_id` → `checkout_attempts(id)`, on delete restrict

### refund_notices

Which outcomes of a CHIP refund its payer has been emailed (#1251), so each is told once. A payer who hears that a refund failed, and later that it completed, has two rows. Written only by `claim_refund_summary`, just before the email is sent. A `duplicate_payment` or `gateway_dashboard` refund never has one. Service role only.

| column               | data_type        | required / optional       | usage / purpose                                                  | visibility |
| -------------------- | ---------------- | ------------------------- | ---------------------------------------------------------------- | --- |
| `checkout_refund_id` | `integer`        | required                  | The CHIP refund.                                                 | private |
| `outcome`            | `refund_outcome` | required                  | What the email said about it: `processing`, `completed` or `failed`. | private |
| `sent_at`            | `timestamptz`    | required, default `now()` | When the notice was recorded.                                    | private |

Constraints on `refund_notices`:

- Primary key: `(checkout_refund_id, outcome)`
- Foreign key `checkout_refund_id` → `checkout_refunds(id)`, on delete cascade

### early_payout_requests

An organizer's request to be paid part of a tournament's net revenue before the automatic payout, and the platform admin's review of it. Was the `kind = 'early'` rows of `payouts`, which carried the request and the review on the transfer itself: a rejected request was a `payouts` row that never moved money, and a retry copied the reason, slot and review onto a new row. Now a request is reviewed here, and only an approved one gets a [payouts](#payouts) row, the transfer.

- **At most two per tournament.** `request_seq` is the lowest free slot, 1 or 2. A rejected request holds no slot, so an amount the admin turns down doesn't cost the organizer a request.
- **A request reserves its amount while it waits.** `available_payout_cents` counts `pending` requests along with live payouts, so nothing else can promise the same money; `early_payout_cap` counts them against the ceiling.
- **Approval re-runs every check** the request made (`early_payout_problem`, the cap), because days may have passed, and creates the request's `payouts` row in the same transaction; the route then sends it.
- **A failed transfer is retried under the same request.** The retry is a new `payouts` row pointing at the same request (`queue_payout`; `superseded_by` links the failed one), without a new review; it re-runs the checks and may send less than the request when the cap has dropped since. So the request keeps its slot. Today a failed early payout frees its slot and the organizer files a new request, which is reviewed again.
- **One in flight at a time.** No new request while one is `pending`, and none while an earlier request's transfer is `pending` or `processing`; `request_early_payout` checks the second under the tournament lock (`early_payout_problem`'s `early_payout_in_flight`).

| column         | data_type         | required / optional                   | usage / purpose                                                        | visibility |
| -------------- | ----------------- | ------------------------------------- | ---------------------------------------------------------------------- | --- |
| `id`           | `integer`         | generated (identity)                  | Request id; only in platform admins' review URL, so not a `uuid`.      | private |
| `tournament_id`| `uuid`            | required                              | The tournament; its organizing organization is the one paid.           | private |
| `request_seq`  | `smallint`        | required                              | Which of the tournament's two early payouts this is: 1 or 2.           | private |
| `amount_cents` | `integer`         | required                              | Amount requested, reserved while `pending`; the most its transfers may send. | private |
| `reason`       | `text`            | required                              | Organizer's reason.                                                    | private |
| `status`       | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected`; was `payouts.approval`.            | private |
| `requested_by` | `uuid`            | optional                              | Organizer who asked.                                                   | private |
| `requested_at` | `timestamptz`     | required, default `now()`             | When it was filed.                                                     | private |
| `reviewed_by`  | `uuid`            | optional                              | Admin who decided.                                                     | private |
| `reviewed_at`  | `timestamptz`     | optional                              | When it was decided.                                                   | private |
| `review_note`  | `text`            | optional                              | Admin's note on the decision; required on rejection.                   | private |

Constraints on `early_payout_requests`:

- Primary key: `(id)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Unique `(id, tournament_id)` (index `uq_early_payout_requests_id_tournament`): the target of the same-tournament foreign key from `payouts`
- Unique `(tournament_id, request_seq)` where `status <> 'rejected'` (index `uq_early_payout_requests_seq`): two slots per tournament; replaces `uniq_early_payout_seq_per_tournament` on `payouts`
- Unique `(tournament_id)` where `status = 'pending'` (index `uq_early_payout_requests_one_pending`): one request awaiting review. The old `uniq_live_early_payout_per_tournament` on `payouts` covered both a request awaiting review and an early payout in flight; this index takes the first, and the `payouts` index of that name keeps the second
- `chk_early_payout_requests_amount_positive`: `amount_cents > 0`
- `chk_early_payout_requests_request_seq`: `request_seq BETWEEN 1 AND 2`
- `chk_early_payout_requests_reason`: `btrim(reason) <> ''`
- `chk_early_payout_requests_review_note`: `((status <> 'rejected') OR (review_note IS NOT NULL)) AND ((status <> 'pending') OR (review_note IS NULL))`
- `chk_early_payout_requests_review_shape`: `(status = 'pending') = (reviewed_at IS NULL)`
- `chk_early_payout_requests_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= requested_at)`
- `chk_early_payout_requests_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`

### payouts

One CHIP Send transfer of money out to an organization, one row per attempt. A failed payout is terminal; a retry is a new row. Why the money is sent is the row's source: an approved [early_payout_requests](#early_payout_requests) row, or none for the automatic payout after the tournament. The transfer columns name no purpose, so another reason to send money later (such as prizes) adds a source column, not another table. Was also the early payout request and its review (`kind`, `request_seq`, `reason`, `approval`, `reviewed_by`, `reviewed_at`, `review_note`), which move to `early_payout_requests`; a row now exists only for money that is meant to be sent. `organization_id` is dropped: the tournament has it, and an organization with payouts can't be deleted (its `checkout` entries on `ledger` restrict it), and `tournaments.organization_id` is required; the `payout` entry on `ledger` still keeps `organization_id`.

| column                      | data_type         | required / optional                   | usage / purpose                                                   | visibility |
| --------------------------- | ----------------- | ------------------------------------- | ----------------------------------------------------------------- | --- |
| `id`                        | `uuid`            | required, default `gen_random_uuid()` | Payout id; also the CHIP Send `reference` (idempotency key).      | private |
| `tournament_id`             | `uuid`            | required                              | The tournament; its `organization_id` is the organizing organization (replaces `payouts.organization_id`). | private |
| `recipient_org_id`          | `uuid`            | required                              | Who is paid: the organizer or its accepted beneficiary (was `recipient_organization_id`). | private |
| `recipient_org_bank_acc_id` | `uuid` | optional                              | The recipient's bank account the money was sent to; set on send (was `bank_account_id`). | private |
| `early_payout_request_id`   | `integer`         | optional                              | The approved early payout request this transfer pays; NULL = the automatic payout (replaces `kind`). | private |
| `superseded_by`             | `uuid`            | optional                              | The retry that replaced this payout.                              | private |
| `amount_cents`              | `integer`         | required                              | Amount that may be sent, reserved while the payout is live and lowered at send time to what is still available; the amount in the CHIP Send instruction. For an early payout, at most the request's `amount_cents`. What CHIP says actually left is the `payout` entry on `ledger` (replaces `settled_amount_cents`). | private |
| `status`                    | `payout_status`   | required, default `'pending'`         | `pending`, `processing`, `paid` or `failed`.                      | private |
| `requested_by`              | `uuid`            | optional                              | Who started the transfer: the admin who queued, approved or retried it; NULL when the payout cron queued it. | private |
| `gateway_payout_id`  | `bigint`          | optional                              | CHIP Send instruction id.                                         | private |
| `send_budget_request_id`    | `integer`         | optional                              | The CHIP Send budget request (`send_budget_requests`) this payout waited on, set when the Send balance was short; replaces `chip_send_limit_id`. | private |
| `gateway_receipt_url`          | `text`            | optional                              | CHIP receipt link.                                                | private |
| `failure_reason`            | `text`            | optional                              | Why it failed.                                                    | private |
| `sent_at`                   | `timestamptz`     | optional                              | When the CHIP Send instruction went out (status became `processing`). | private |
| `processed_at`              | `timestamptz`     | optional                              | When it was settled (paid or failed).                             | private |
| `created_at`                | `timestamptz`     | required, default `now()`             | When it was created.                                              | private |

Constraints on `payouts`:

- Primary key: `(id)`
- Foreign key `(recipient_org_bank_acc_id, recipient_org_id)` → `organization_bank_accounts(id, organization_id)`, on delete restrict: the account must be the recipient's. Restrict, not set null: an account a payout points at is only ever masked (`redacted_at`), never deleted, and set null on a two-column key would also clear the recipient
- Foreign key `(early_payout_request_id, tournament_id)` → `early_payout_requests(id, tournament_id)`, on delete restrict: the request must be the same tournament's
- Foreign key `recipient_org_id` → `organizations(id)`, on delete restrict
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `send_budget_request_id` → `send_budget_requests(id)`, on delete restrict
- Foreign key `superseded_by` → `payouts(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(tournament_id)` where `(early_payout_request_id IS NULL) AND (status IN ('pending', 'processing'))` (index `uq_payouts_automatic_per_tournament`)
- Unique `(early_payout_request_id)` where `(status <> 'failed') AND (superseded_by IS NULL)` (index `uq_payouts_per_early_request`): a request is paid by one transfer; only a failed one may be retried. One that was retried and then completed after all isn't counted, so it can be booked beside its retry
- Unique `(tournament_id)` where `(early_payout_request_id IS NOT NULL) AND (status IN ('pending', 'processing'))` (index `uq_payouts_live_early_per_tournament`): one early payout in flight per tournament
- Unique `(gateway_payout_id)` where `gateway_payout_id IS NOT NULL` (index `uq_payouts_gateway_payout`)
- `chk_payouts_amount_positive`: `amount_cents > 0`
- `chk_payouts_failure_reason`: `(status = 'failed') = (failure_reason IS NOT NULL)`
- `chk_payouts_processed_at`: `(status IN ('paid', 'failed')) = (processed_at IS NOT NULL)`
- `chk_payouts_sent_at`: `(status <> 'processing') OR (sent_at IS NOT NULL)`
- `chk_payouts_superseded_failed`: `(superseded_by IS NULL) OR (status IN ('failed', 'paid'))`
- `trg_payouts_early_request`: trigger on insert: the early payout request is `approved`, and `amount_cents` is at most its `amount_cents`
- `trg_payouts_booked`: constraint trigger on `payouts` and `ledger`, checked at commit: `status = 'paid'` exactly when a `payout` entry on `ledger` points at the payout; replaces `chk_payouts_payment` and `chk_payouts_paid_shape` (`payment_id` dropped, the ledger entry points here instead); the settled amount is the entry's `amount_cents`, negated, so `settled_amount_cents` and `chk_payouts_settled_amount` are dropped
- Dropped with the columns they checked: `chk_payouts_auto_shape`, `chk_payouts_early_shape`, `chk_payouts_reason`, `chk_payouts_review_note`, `chk_payouts_review_shape`, `chk_payouts_reviewed_at`, `chk_payouts_reviewed_by` (the review checks move to `early_payout_requests`)

### send_budget_requests

A request to move money from the platform's CHIP Collect settlement into its CHIP Send balance (CHIP calls it a send limit), so payouts can be sent. CHIP emails the account's approvers, and one of them approves it in CHIP before the 12:00 PM (MYT) cut-off. It tops up the platform's balance, not one payout's, so it is its own row; was `payouts.chip_send_limit_id`, which kept only the latest request and lost an expired one when it was replaced.

- **Requested when a payout comes up short.** `executePayout` finds the Send balance below the payout plus the RM1 transfer fee (or CHIP refuses the send for want of balance) and leaves the payout `pending`. The daily run then makes one request for every payout that came up short, fees included, less the balance, and points them at it (`payouts.send_budget_request_id`); a payout an admin sends by hand asks straight away. A payout is awaiting budget while its request is neither approved nor expired.
- **One pending at a time, platform-wide.** Every approval request emails every approver, so a payout that comes up short while a request is pending points at that one and waits, instead of asking again. Once it is approved, the next run sends what the balance covers, and a payout still short asks again. Today each short payout requests its own allocation.
- **Each run reads CHIP and records the outcome once**: `approved_at` when CHIP reports it approved, or `expired_at` and CHIP's `expiry_reason` (the settlement no longer covered it, the cut-off passed, a newer request superseded it, or the settlement is on hold). An expired request is replaced by a new row, and the payouts waiting on it move to the new one; the expired row stays as history.
- **Read by platform admins only**, for the payout queue's "awaiting budget"; written only by the payout run through server-only functions.

| column               | data_type     | required / optional       | usage / purpose                                                                   | visibility |
| -------------------- | ------------- | ------------------------- | --------------------------------------------------------------------------------- | --- |
| `id`                 | `integer`     | generated (identity)      | Budget request id (server-only identity).                                         | private |
| `gateway_budget_request_id` | `bigint`      | required                  | CHIP Send's send limit id.                                                        | private |
| `amount_cents`       | `integer`     | required                  | Amount requested, in sen: the payout plus the RM1 transfer fee (`CHIP_SEND_FEE_CENTS`). | private |
| `approved_at`        | `timestamptz` | optional                  | When CHIP was first seen reporting it approved.                                   | private |
| `expired_at`         | `timestamptz` | optional                  | When CHIP was first seen reporting it expired.                                    | private |
| `expiry_reason`      | `text`        | optional                  | CHIP's `expiry_reason`, as reported.                                              | private |
| `created_at`         | `timestamptz` | required, default `now()` | When it was requested.                                                            | private |

Constraints on `send_budget_requests`:

- Primary key: `(id)`
- Unique `(gateway_budget_request_id)` (index `uq_send_budget_requests_gateway_budget_request`)
- Unique `((true))` where `(approved_at IS NULL) AND (expired_at IS NULL)` (index `uq_send_budget_requests_one_pending`): one pending request, platform-wide
- `chk_send_budget_requests_amount_positive`: `amount_cents > 0`
- `chk_send_budget_requests_outcome`: `(approved_at IS NULL) OR (expired_at IS NULL)`: a request ends one way
- `chk_send_budget_requests_expiry_reason`: `(expiry_reason IS NULL) OR (expired_at IS NOT NULL)`
- `chk_send_budget_requests_approved_at`: `(approved_at IS NULL) OR (approved_at >= created_at)`
- `chk_send_budget_requests_expired_at`: `(expired_at IS NULL) OR (expired_at >= created_at)`

### chargebacks

A payer's dispute that CHIP charged back (#916), one row per CHIP payment. The organizer loses its share of each line charged back (`net_amount_cents`) and the platform its commission (`platform_fee_cents`), as for a refund; once the organizer has been paid out, the shortfall is what it owes back. An open one blocks payouts. Booked on `ledger`: a `chargeback` entry for each entry-fee line it covers, and a `chargeback_reversal` entry for each of those lines if the dispute is won.

| column                     | data_type           | required / optional                   | usage / purpose                                          | visibility |
| -------------------------- | ------------------- | ------------------------------------- | -------------------------------------------------------- | --- |
| `id`                       | `integer`           | generated (identity)                  | Chargeback id; only in platform admins' chargeback URL (CHIP has its own ids), so not a `uuid`. | private |
| `gateway_chargeback_id`          | `varchar(255)`      | required                              | CHIP payment id of the chargeback.                       | private |
| `gateway_reversal_id` | `varchar(255)`      | optional                              | CHIP payment id of the reversal, if the dispute was won. | private |
| `gateway_transaction_id`         | `varchar(255)`      | required                              | CHIP purchase that was disputed.                         | private |
| `tournament_id`            | `uuid`              | required                              | The tournament.                                          | private |
| `checkout_attempt_id`      | `uuid`              | required                              | The disputed registration purchase.                      | private |
| `amount_cents`             | `integer`           | required                              | Amount charged back.                                     | private |
| `payment_method`           | `varchar(50)`       | optional                              | CHIP's payment method code as reported, as on `checkout_attempts`. | private |
| `status`                   | `chargeback_status` | required, default `'open'`            | `open`, `reversed` or `lost`.                            | private |
| `opened_at`                | `timestamptz`       | required, default `now()`             | When CHIP reported it.                                   | private |
| `resolved_at`              | `timestamptz`       | optional                              | When it was reversed or closed as lost.                  | private |
| `resolved_by`              | `uuid`              | optional                              | Admin who closed it.                                     | private |

Constraints on `chargebacks`:

- Primary key: `(id)`
- Foreign key `checkout_attempt_id` → `checkout_attempts(id)`, on delete restrict
- Foreign key `resolved_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(gateway_chargeback_id)` (`uq_chargebacks_gateway_chargeback_id`)
- Unique `(gateway_reversal_id)` (`uq_chargebacks_gateway_reversal_id`)
- `chk_chargebacks_amount_positive`: `amount_cents > 0`
- `chk_chargebacks_resolved_by`: `(resolved_by IS NULL) OR (resolved_at IS NOT NULL)`
- `chk_chargebacks_resolved_shape`: `(status = 'open') = (resolved_at IS NULL)`

### ledger

Every movement of money into or out of the platform's CHIP account, one row per movement: entry fees in, refunds and payouts out, chargebacks out and their reversals back in, money an organizer paid back, and CHIP's own fees. The account's balance, or a tournament's, is the sum of `amount_cents`, so it can be reconciled against the CHIP balance.

- **Append-only.** A row records money that has already moved. It is never updated or deleted, and a correction is a new row, so there is no status: a refund or payout is booked when it settles. A won chargeback dispute adds `chargeback_reversal` rows instead of undoing the `chargeback` rows (today `record_chargeback_reversal` flips them to `failed`).
- **Signed amounts:** positive into the account, negative out of it.
- **Each row points at what it books**, one source per type. A `checkout` row is a paid checkout attempt's whole purchase (`total_gross_cents`). A `refund`, `chargeback` or `chargeback_reversal` row books one entry-fee line (`payment_id`; for a `refund`, the refund's own `refunds.payment_id`) for the amount refunded or charged back, and `platform_fee_cents` is the commission that goes back with it. A `payout` row is what CHIP says left for a paid payout (its webhook or instruction `amount`, else the payout's `amount_cents`); it is the only record of the settled amount. A `gateway_fee` row is what CHIP charged for one purchase, refund, payout, dispute or bank account verification, and points at that one source (#1283).
- **CHIP's fees are the platform's cost.** `gateway_fee` entries never count toward what an organizer is owed or owes back (`tournament_payout_summary` leaves them out); they're there so the ledger matches the real CHIP balance.
- **Written only by** `settle_checkout_attempt` (`checkout`), `settle_refund` and `record_out_of_band_refund` (`refund`), `settle_payout` (`payout`), `record_chargeback` and `record_chargeback_reversal` (`chargeback`, `chargeback_reversal`) and `record_payout_adjustment` (`adjustment`), each in the same transaction as the change it books. A `gateway_fee` entry is booked by `record_gateway_fee`, called by the function that settles its source, or later when CHIP reports the fee ([pending_gateway_fees](#pending_gateway_fees)).

| column                | data_type           | required / optional       | usage / purpose                                                                 | visibility |
| --------------------- | ------------------- | ------------------------- | ------------------------------------------------------------------------------- | --- |
| `id`                  | `bigint`            | generated (identity)      | Entry id (server-only identity); the highest is the newest.                     | private |
| `type`                | `ledger_entry_type` | required                  | `checkout`, `refund`, `payout`, `chargeback`, `chargeback_reversal`, `adjustment` or `gateway_fee`. | private |
| `amount_cents`        | `integer`           | required                  | Signed amount in sen: positive into the account, negative out.                  | private |
| `currency`            | `char(3)`           | required, default `'MYR'` | ISO 4217 currency code.                                                         | private |
| `tournament_id`       | `uuid`              | optional                  | Tournament the money belongs to. Null only for the fee of a bank account verification (#1283). | private |
| `organization_id`     | `uuid`              | required                  | The organizing organization, always (even when a beneficiary is paid).          | private |
| `checkout_attempt_id` | `uuid`              | optional                  | `checkout`: the paid purchase. `gateway_fee`: the purchase CHIP charged for.     | private |
| `payment_id`          | `bigint`            | optional                  | `refund`, `chargeback`, `chargeback_reversal`: the entry-fee line refunded or charged back (for a `refund`, the same line as `refunds.payment_id`). | private |
| `refund_id`           | `integer`           | optional                  | `refund`: the refund that settled.                                              | private |
| `checkout_refund_id`  | `integer`           | optional                  | `gateway_fee`: the CHIP refund it charged for, which can cover several players (#1283). | private |
| `payout_id`           | `uuid`              | optional                  | `payout`: the payout that was paid. `gateway_fee`: the payout CHIP charged for. | private |
| `chargeback_id`       | `integer`           | optional                  | `chargeback`, `chargeback_reversal`: the dispute. `gateway_fee`: the dispute CHIP charged for. | private |
| `organization_bank_account_id` | `uuid`     | optional                  | `gateway_fee`: the bank account CHIP charged to verify (#1283).                 | private |
| `gateway_bank_account_id` | `bigint`        | optional                  | `gateway_fee`: CHIP's id for that account, so registering it again under a new id is another fee. | private |
| `platform_fee_cents`  | `integer`           | optional                  | `refund`, `chargeback`, `chargeback_reversal`: how much of the amount is our commission, with the same sign (#1281). | private |
| `manual_reference`    | `text`              | optional                  | `adjustment`: bank/transfer reference for money the organizer paid back.        | private |
| `created_at`          | `timestamptz`       | required, default `now()` | When the money moved (was `payments.paid_at` on these rows).                    | private |

Constraints on `ledger`:

- Primary key: `(id)`
- Foreign key `chargeback_id` → `chargebacks(id)`, on delete restrict
- Foreign key `checkout_attempt_id` → `checkout_attempts(id)`, on delete restrict
- Foreign key `checkout_refund_id` → `checkout_refunds(id)`, on delete restrict
- Foreign key `(organization_bank_account_id, organization_id)` → `organization_bank_accounts(id, organization_id)`, on delete restrict: the account is the organization's own, and one with a fee is masked, never deleted
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- Foreign key `payment_id` → `payments(id)`, on delete restrict
- Foreign key `payout_id` → `payouts(id)`, on delete restrict
- Foreign key `refund_id` → `refunds(id)`, on delete restrict
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(checkout_attempt_id)` where `type = 'checkout'` (index `uq_ledger_checkout`): a purchase is booked once
- Unique `(refund_id)` where `type = 'refund'` (index `uq_ledger_refund`): a refund is booked once
- Unique `(payout_id)` where `type = 'payout'` (index `uq_ledger_payout`): a payout is booked once
- Unique `(chargeback_id, payment_id, type)` where `type IN ('chargeback', 'chargeback_reversal')` (index `uq_ledger_chargeback_line`): within a dispute, a line is charged back once and reversed at most once
- Unique `(checkout_attempt_id, checkout_refund_id, payout_id, chargeback_id, organization_bank_account_id, gateway_bank_account_id)` `NULLS NOT DISTINCT` where `type = 'gateway_fee'` (index `uq_ledger_gateway_fee`): one fee per source, and per registration of a bank account
- `chk_ledger_amount_sign`: `(amount_cents <> 0) AND ((type IN ('checkout', 'chargeback_reversal', 'adjustment')) = (amount_cents > 0))`
- `chk_ledger_currency`: `currency ~ '^[A-Z]{3}$'`
- `chk_ledger_checkout`: `((type <> 'checkout') OR (checkout_attempt_id IS NOT NULL)) AND ((checkout_attempt_id IS NULL) OR (type IN ('checkout', 'gateway_fee')))`
- `chk_ledger_platform_fee`: set exactly on `refund`, `chargeback` and `chargeback_reversal` entries, with the sign of `amount_cents` and never more than it
- `chk_ledger_payment`: `(type IN ('refund', 'chargeback', 'chargeback_reversal')) = (payment_id IS NOT NULL)`
- `chk_ledger_refund`: `(type = 'refund') = (refund_id IS NOT NULL)`
- `chk_ledger_checkout_refund`: `(checkout_refund_id IS NULL) OR (type = 'gateway_fee')`
- `chk_ledger_organization_bank_account`: `((organization_bank_account_id IS NULL) OR (type = 'gateway_fee')) AND ((organization_bank_account_id IS NULL) = (gateway_bank_account_id IS NULL))`
- `chk_ledger_tournament`: `(tournament_id IS NULL) = (organization_bank_account_id IS NOT NULL)`
- `chk_ledger_payout`: `((type <> 'payout') OR (payout_id IS NOT NULL)) AND ((payout_id IS NULL) OR (type IN ('payout', 'gateway_fee')))`
- `chk_ledger_chargeback`: `((type NOT IN ('chargeback', 'chargeback_reversal')) OR (chargeback_id IS NOT NULL)) AND ((chargeback_id IS NULL) OR (type IN ('chargeback', 'chargeback_reversal', 'gateway_fee')))`
- `chk_ledger_gateway_fee`: `(type <> 'gateway_fee') OR (num_nonnulls(checkout_attempt_id, checkout_refund_id, payout_id, chargeback_id, organization_bank_account_id) = 1)`: a fee has exactly one source
- `chk_ledger_manual_reference`: `(type = 'adjustment') = (manual_reference IS NOT NULL)`
- `chk_ledger_manual_reference_not_blank`: `(manual_reference IS NULL) OR (btrim(manual_reference) <> '')`
- Append-only trigger: no UPDATE or DELETE, except a retention purge's deletes

### pending_gateway_fees

Every settled payment, refund and payout, and every bank account registered with CHIP, whose fee isn't known yet (#1283). A work list for the daily job (`/api/v1/cron/gateway-fees`), not a record: a row goes when its fee is booked, or when CHIP is taken to have charged nothing. So a source with no row here and no `gateway_fee` entry cost nothing. Written only by `record_gateway_fee`.

| column | data_type | required / optional | usage / purpose | visibility |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | generated (identity) | Row id (server-only identity). | private |
| `checkout_attempt_id` | `uuid` | optional | The paid purchase. | private |
| `checkout_refund_id` | `integer` | optional | The CHIP refund. | private |
| `payout_id` | `uuid` | optional | The payout that was paid. | private |
| `organization_bank_account_id` | `uuid` | optional | The bank account that was registered. | private |
| `gateway_bank_account_id` | `bigint` | optional | CHIP's id for that registration. | private |
| `last_answer_cents` | `integer` | optional | CHIP's last answer: `0`, or null when it named no fee or hasn't been asked. A 0 is believed 7 days after the source settled. | private |
| `last_asked_at` | `timestamptz` | optional | When CHIP was last asked, or last answered. Asked again after 20 hours. | private |
| `created_at` | `timestamptz` | required, default `now()` | When the source settled. After 30 days the job stops asking. | private |

Constraints on `pending_gateway_fees`:

- Primary key: `(id)`
- Foreign keys `checkout_attempt_id` → `checkout_attempts(id)`, `checkout_refund_id` → `checkout_refunds(id)` and `payout_id` → `payouts(id)`, on delete cascade
- Foreign key `organization_bank_account_id` → `organization_bank_accounts(id)`, on delete restrict: a replaced account whose fee isn't booked yet is masked, not deleted
- Unique `(checkout_attempt_id, checkout_refund_id, payout_id, organization_bank_account_id, gateway_bank_account_id)` `NULLS NOT DISTINCT` (`uq_pending_gateway_fees_source`)
- `chk_pending_gateway_fees_source`: `num_nonnulls(checkout_attempt_id, checkout_refund_id, payout_id, organization_bank_account_id) = 1`
- `chk_pending_gateway_fees_organization_bank_account`: `(organization_bank_account_id IS NULL) = (gateway_bank_account_id IS NULL)`
- `chk_pending_gateway_fees_last_answer`: `(last_answer_cents IS NULL) OR (last_answer_cents = 0 AND last_asked_at IS NOT NULL)`

## Prizes

### tournament_prize_categories

A tournament's prize groups (Open, U12, Best Female, …), one row per category; a special prize is a category with a single prize and no placement. Replaces the `categories` and `special` arrays of the old `tournaments.prizes` jsonb. Written only by `replace_tournament_prizes`, which saves the whole set at once (like `replace_tournament_schedule`).

| column           | data_type              | required / optional                   | usage / purpose                                                                                                   | visibility |
| ---------------- | ---------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --- |
| `id`             | `uuid`                 | required, default `gen_random_uuid()` | Category id.                                                                                                      | public |
| `tournament_id`  | `uuid`                 | required                              | The tournament.                                                                                                   | public |
| `name`           | `varchar(255)`         | required                              | Category name as shown to players, e.g. "Open" or "Best Female".                                                  | public |
| `sort_order`     | `smallint`             | required                              | Position on the tournament page, ascending: the lowest value (from 0) is shown first.                                                                                  | public |
| `is_oku`         | `boolean`              | required, default `false`             | The organizer marked it as an OKU prize: only a player whose OKU card is approved can win it (#1180). The name doesn't decide it. | public |
| `created_at`     | `timestamptz`          | required, default `now()`             | When it was saved.                                                                                                | public |

Constraints on `tournament_prize_categories`:

- Primary key: `(id)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Unique `(tournament_id, id)` (index `uq_tournament_prize_categories_tournament_id`): the target of the same-tournament foreign key from `tournament_prizes`
- Unique `(tournament_id, lower(btrim(name)))` (index `uq_tournament_prize_categories_name`)
- Unique `(tournament_id, sort_order)` (index `uq_tournament_prize_categories_sort_order`)
- `chk_tournament_prize_categories_name`: `btrim(name) <> ''`
- `chk_tournament_prize_categories_sort_order`: `sort_order >= 0`

### tournament_prizes

One prize within a category, and who won it: a placement (1st, 2nd, …) or the single prize of a special category. A prize can be cash, items (trophy, medal, certificate, other) or both. "Top 10 get RM50 each" is saved as ten rows, so each row has at most one winner. Organizers hand over prizes themselves, cash included: the platform records who won (#831, shown on the winners tab) and moves no prize money. Merges the old `tournament_winners` into the prize it records.

Two writers: `replace_tournament_prizes` saves the prize set while no prize has a winner (it refuses once one does), and from the first payment only lets it grow; `record_tournament_winner` and `remove_tournament_winner` set and clear `winner`, `winner_entered_at` and `winner_entered_by`, from the tournament's last day of play through 2 days after it (venue date); from the 3rd day after it the results are final (`results_final_on(end_date)` = `end_date + 3`, was `+ 31`). Who entered a winner is `winner_entered_by`; earlier changes to a prize's winner stay in `audit_logs` (the `audit_trail` trigger).

| column              | data_type      | required / optional                   | usage / purpose                                                                                       | visibility |
| ------------------- | -------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- | --- |
| `id`                | `uuid`         | required, default `gen_random_uuid()` | Prize id.                                                                                             | public |
| `tournament_id`     | `uuid`         | required                              | The tournament; the category's, kept here for the one-prize-per-player rule.                          | public |
| `category_id`       | `uuid`         | required                              | The category.                                                                                         | public |
| `placement`         | `smallint`     | optional                              | Placement within the category, from 1; NULL for a special prize (was `place`).                        | public |
| `cash_cents`        | `integer`      | optional                              | Cash prize in sen; NULL when the prize has no cash.                                                   | public |
| `items`             | `prize_item[]` | required, default `'{}'`              | Non-cash items: `trophy`, `medal`, `certificate`, `other`.                                            | public |
| `description`       | `varchar(255)` | optional                              | What the items are, e.g. "Chess clock" or "RM50 book voucher"; required when `items` has `other`.     | public |
| `winner`            | `uuid`         | optional                              | The winning player (`players.id`); NULL until entered.                                                | public: the winners tab, through `public_tournament_winners` |
| `winner_entered_by` | `uuid`         | optional                              | Who entered the winner (organization staff or a platform admin); NULL once that account is deleted.   | private |
| `winner_entered_at` | `timestamptz`  | optional                              | When the winner was entered.                                                                          | private |
| `created_at`        | `timestamptz`  | required, default `now()`             | When the prize was saved.                                                                             | private |

Constraints on `tournament_prizes`:

- Primary key: `(id)`
- Foreign key `(tournament_id, category_id)` → `tournament_prize_categories(tournament_id, id)`, on delete cascade: the category must be the same tournament's
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Foreign key `winner` → `players(id)`, on delete set null: deleting a player clears the winner, the prize stays
- Foreign key `winner_entered_by` → `users(id)`, on delete set null
- Unique `(category_id, placement)` nulls not distinct (index `uq_tournament_prizes_placement`): one prize per placement, and at most one without a placement
- Unique `(tournament_id, winner)` where `winner IS NOT NULL` (index `uq_tournament_prizes_one_per_player`): prizes aren't cumulative, one prize per player per tournament (#901); replaces the cross-table `one_prize_per_player` trigger
- `chk_tournament_prizes_cash_positive`: `cash_cents > 0`
- `chk_tournament_prizes_description`: `(description IS NULL) OR (btrim(description) <> '')`
- `chk_tournament_prizes_has_value`: `(cash_cents IS NOT NULL) OR (cardinality(items) > 0)`
- `chk_tournament_prizes_other_described`: `(NOT ('other' = ANY (items))) OR (description IS NOT NULL)`
- `chk_tournament_prizes_placement_positive`: `placement > 0`
- `chk_tournament_prizes_winner_entered_at`: `(winner IS NULL) OR (winner_entered_at IS NOT NULL)`
- `chk_tournament_prizes_winner_entered_by`: `(winner_entered_by IS NULL) OR (winner IS NOT NULL)`: cleared with the winner, by a trigger when the player is deleted

### winner_entry_reminders

Reminder emails asking organizers to enter their winners (#832; was `winner_reminders`, which read as reminders sent to winners), one row per tournament and stage, while a tournament has winners still to enter (`tournaments_awaiting_winners`). `first` goes out the day after the last day of play; `second` the day after the first (was 7 days), by venue date, so both land before the results are final on the 3rd day after the tournament. No third stage.

| column          | data_type               | required / optional       | usage / purpose               | visibility |
| --------------- | ----------------------- | ------------------------- | ----------------------------- | --- |
| `tournament_id` | `uuid`                  | required                  | The tournament.               | private |
| `stage`         | `winner_entry_reminder_stage` | required                  | `first` or `second` reminder. | private |
| `sent_at`       | `timestamptz`           | required, default `now()` | When it was recorded/sent.    | private |

Constraints on `winner_entry_reminders`:

- Primary key: `(tournament_id, stage)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade

## Operations

### audit_logs

Trigger-based audit trail of regulated tables (PDPA): before/after row snapshots, written by the `audit_trail` trigger (`audit_trigger_func`).

- **Audited: a table where someone can change a row in a way the platform may have to explain later**, to a regulator, a payment dispute or the person whose data it is. That is editable personal data, money records that change state, who may act for whom, and admin decisions about someone's rights or money. 33 tables:
  - Accounts and authority: `users`, `user_global_roles`, `organization_staff`, `organization_invitations`
  - Players and guardianship: `players`, `player_details`, `player_national_rating_ids`, `oku_verifications`, `guardianships`, `helper_invitations`, `account_handover`, `profile_claim_requests`
  - Organizations: `organizations`, `organization_applications`, `organization_pricing_plans`, `organization_bank_accounts`, `organization_documents`
  - Tournaments: `commission_rates`, `tournaments`, `tournament_details`, `tournament_entry_fees`, `tournament_cancellation_requests`, `tournament_reschedule_requests`, `tournament_reschedule_responses`, `registrations`
  - Money: `checkout_attempts`, `payments`, `refunds`, `checkout_refunds`, `early_payout_requests`, `payouts`, `chargebacks`
  - Prizes: `tournament_prizes`
- **Not audited:** tables whose rows are never edited, which are their own history (`ledger`, `terms_acceptances`, `organizer_agreement_acceptances`, `sensitive_data_consents`); reference data changed only by migrations, whose history is git (`roles`, `permissions`, `role_permissions`); imported public ratings (`fide_players`, `fide_ratings`, `national_players`, `national_ratings`); public detail with nothing riding on its changes (`tournament_schedules`, `tournament_prize_categories`); rows only the system stamps, which CHIP also records (`send_budget_requests`, `pending_gateway_fees`); housekeeping (`account_deletion_emails`, `refund_notices`, `guardianship_age_out_notices`, `winner_entry_reminders`, `tournament_request_reminders`, `bug_reports`, `mct_id_counters`); and `audit_logs` itself.
- **Sensitive columns are masked in the snapshots.** `audit_trigger_func` writes `organization_bank_accounts.account_number` as `****` and its last four digits, as the row's own redaction does, masks `token_hash` on `organization_invitations`, `helper_invitations` and `account_handover` the same way, keeps only the file extension of `organization_documents.storage_path` and `original_filename`, and leaves out `oku_verifications.document_path`; otherwise masking a replaced account, or deleting an account, would leave the full value in `old_data` for good.
- **Kept 1 year, money included.** A daily purge (`prune_audit_logs`) deletes older entries. The money records themselves stay at least 7 years in their own tables.
- **Deleting an account deletes its history too.** When the account is purged, 30 days after `deleted_at`, `purge_account_audit_logs` deletes the person's entries that aren't about money at once. Their money entries stay until they are 1 year old, with personal data replaced by `[anonymised]`; ids, amounts, states and times survive.

| column            | data_type      | required / optional           | usage / purpose                                   | visibility |
| ----------------- | -------------- | ----------------------------- | ------------------------------------------------- | --- |
| `id`              | `bigint`       | generated (identity)          | Log id.                                           | private |
| `table_name`      | `varchar(50)`  | required                      | Audited table.                                    | private |
| `record_id`       | `text`         | required                      | Primary key of the changed row, as text.          | private |
| `action`          | `audit_action` | required                      | `INSERT`, `UPDATE` or `DELETE`.                   | private |
| `changed_by`      | `uuid`         | optional                      | Who made the change.                              | private |
| `organization_id` | `uuid`         | optional                      | Organization the row belongs to, for RLS scoping. | private |
| `context`         | `varchar(100)` | required, default `'trigger'` | What made the change (default `trigger`).         | private |
| `old_data`        | `jsonb`        | optional                      | Row before the change.                            | private |
| `new_data`        | `jsonb`        | optional                      | Row after the change.                             | private |
| `created_at`      | `timestamptz`  | required, default `now()`     | When it happened.                                 | private |

Constraints on `audit_logs`:

- Primary key: `(id)`
- Foreign key `changed_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete set null

### bug_reports

In-app bug reports (#616): the private half of a public GitHub issue, saved before GitHub is called.

| column                | data_type     | required / optional                   | usage / purpose                                           | visibility |
| --------------------- | ------------- | ------------------------------------- | --------------------------------------------------------- | --- |
| `id`                  | `uuid`        | required, default `gen_random_uuid()` | Report id.                                                | private |
| `user_id`             | `uuid`        | optional                              | Reporter; NULL when signed out or after account deletion. | private |
| `description`         | `text`        | required                              | What happened.                                            | private |
| `details`             | `text`        | optional                              | Steps or extra details.                                   | private |
| `github_issue_number` | `integer`     | optional                              | GitHub issue number once filed.                           | private |
| `filed_at`            | `timestamptz` | optional                              | When the issue was filed.                                 | private |
| `filing_error`        | `text`        | optional                              | Why filing failed (support files it by hand).             | private |
| `created_at`          | `timestamptz` | required, default `now()`             | When the report was sent.                                 | private |
| `path`                | `text`        | optional                              | Page the report was sent from.                            | private |
| `viewport`            | `text`        | optional                              | Browser viewport size.                                    | private |
| `user_agent`          | `text`        | optional                              | Browser user agent.                                       | private |
| `app_version`         | `text`        | optional                              | App version.                                              | private |
| `sentry_event_id`     | `text`        | optional                              | Linked Sentry event.                                      | private |

Constraints on `bug_reports`:

- Primary key: `(id)`
- Foreign key `user_id` → `users(id)`, on delete set null
- `chk_bug_reports_description`: `description ~ '[^[:space:]]'`
- `chk_bug_reports_filed`: `(github_issue_number IS NULL) = (filed_at IS NULL)`
- `chk_bug_reports_filing_error`: `(filing_error IS NULL) OR (github_issue_number IS NULL)`

## Views

| view                        | purpose                                                                                                                                                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current_fide_ratings`      | The latest month of `fide_ratings` per FIDE id.                                                                                                                                                                                                                                   |
| `current_national_ratings`       | The latest month of `national_ratings` per `(country, id)`.                                                                                                                                                                                                                                     |
| `active_registrations`      | `registrations` that are `confirmed` in a tournament that isn't `cancelled`: the players who will play. The read for reminders, upcoming lists, pairings and exports, so none of them forgets the tournament's status (see [registrations](#registrations)). `security_invoker`, so the caller's RLS on `registrations` applies. |
| `tournament_payout_summary` | Per tournament and organizing organization, computed from `ledger` (the money that moved, `gateway_fee` entries left out) and `payments` (each line's commission at checkout; a paid line is one whose checkout attempt is `paid`): registrations, refunds, chargebacks, platform fee, net revenue, `net_payout_cents` (what the organizer is still owed; negative after a chargeback on a paid-out tournament). |

## Enum types

| type                                | values                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `age_cutoff`                        | `january_1`, `birthday`, `december_31`                                                                                    |
| `account_deletion_step`             | `requested`, `cancelled`                                                                                                  |
| `app_locale`                        | `en`, `ms`                                                                                                                |
| `approval_status`                   | `pending`, `approved`, `rejected`                                                                                         |
| `audit_action`                      | `INSERT`, `UPDATE`, `DELETE`                                                                                              |
| `bank_account_status`               | `pending`, `verified`, `rejected`, `name_mismatch`                                                                        |
| `chargeback_status`                 | `open`, `reversed`, `lost`                                                                                                |
| `chess_title`                       | `GM`, `WGM`, `IM`, `WIM`, `FM`, `WFM`, `CM`, `WCM`                                                                        |
| `entry_fee_tier`                    | `standard`, `titled_players`, `rating_based`, `age_based`, `nationality`, `oku` (was `registration_fee_tier`)                        |
| `gender`                            | `male`, `female`                                                                                                          |
| `guardianship_age_out_stage`        | `upcoming`, `turned_18`, `ended`                                                                                          |
| `guardianship_authorisation_method` | `player_invite`, `guardian_attestation`                                                                                   |
| `guardianship_basis`                | `minor`, `authorised`                                                                                                     |
| `guardianship_relationship`         | `parent`, `legal_guardian`, `carer`, `coach`, `other`                                                                     |
| `guardianship_status`               | `active`, `revoked`, `claimed`                                                                                            |
| `id_type`                           | `nric`, `passport`                                                                                                        |
| `invitation_status`                 | `pending`, `accepted`, `declined`, `revoked`                                                                              |
| `ledger_entry_type`                 | `checkout`, `refund`, `payout`, `chargeback`, `chargeback_reversal`, `adjustment`, `gateway_fee` (replaces `payment_type`: `registration` → `checkout`, `organizer_payout` → `payout`, `chargeback_reversal` and `gateway_fee` added) |
| `org_entity_type`                   | `sports_body`, `company`, `society`, `institution`, `independent`                                                                |
| `payment_status`                    | `pending`, `paid`, `failed`                                                                                               |
| `payout_status`                     | `pending`, `processing`, `paid`, `failed`                                                                                 |
| `player_status`                     | `active`, `inactive`                                                                                                      |
| `pricing_plan`                      | `standard`, `sports_body`                                                                                                 |
| `prize_item`                        | `trophy`, `medal`, `certificate`, `other`                                                                                 |
| `refund_outcome`                    | `processing`, `completed`, `failed` |
| `refund_reason`                     | `tournament_cancelled`, `tournament_rescheduled`, `gateway_dashboard`, `duplicate_payment`, `overcharged`                             |
| `registration_cancellation_reason`  | `payment_failed`, `payment_expired`, `checkout_superseded` (`payment_failed` added for the old `failed_payment` status; `rescheduled_refund` dropped, `withdrawn` says it) |
| `registration_status`               | `pending_payment`, `confirmed`, `cancelled`, `withdrawn` (`failed_payment` and `cancelled_payment` merged into `cancelled`) |
| `reschedule_choice`                 | `keep`, `refund`                                                                                                          |
| `role_scope`                        | `global`, `organization`                                                                                                  |
| `sensitive_data_category`           | `health`                                                                                                                  |
| `time_control_category`             | `classical`, `rapid`, `blitz`                                                                                             |
| `tournament_format`                 | `swiss`, `round_robin`, `knockout`                                                                                        |
| `tournament_request_kind`           | `cancellation`, `reschedule` (function results only)                                                                      |
| `tournament_request_reminder_stage` | `three_days`, `one_day`                                                                                                   |
| `tournament_status`                 | `draft`, `published`, `cancelled`                                                                                         |
| `winner_entry_reminder_stage`       | `first`, `second`                                                                                                         |

## Migrating to this schema

Moving the database to this schema is a rewrite, not a set of deltas: everything below that is built on the current tables goes, and only what this document lists comes back.

The rewritten migrations go one table at a time, in dependency order, one migration file per step for each table: (1) the table with its constraints, unique indexes and the enums it is first to use, (2) its performance indexes, if any, (3) its functions, (4) its triggers, (5) its RLS and policies, (6) its storage bucket and bucket policies, if any; then the next table. A foreign key, trigger, function or policy that needs a later table goes in that later table's files (for example `registrations.current_payment_id` is added with `payments`, and the `audit_trail` triggers on earlier tables with `audit_logs`). A view goes after the last table it reads. Table order: `roles`, `permissions`, `role_permissions`, `users`, `user_global_roles`, `fide_players`, `fide_ratings`, `national_players`, `national_ratings`, `players`, `player_details`, `terms_acceptances`, `oku_verifications`, `sensitive_data_consents`, `guardianships`, `guardianship_age_out_notices`, `helper_invitations`, `account_handover`, `profile_claim_requests`, `organizations`, `audit_logs`, `organizer_agreement_acceptances`, `organization_applications`, `organization_pricing_plans`, `organization_bank_accounts`, `organization_documents`, `organization_staff`, `organization_invitations`, `commission_rates`, `tournaments`, `tournament_details`, `tournament_entry_fees`, `tournament_schedules`, `tournament_prize_categories`, `tournament_prizes`, `tournament_cancellation_requests`, `tournament_reschedule_requests`, `registrations`, `checkout_attempts`, `payments`, `chargebacks`, `refunds`, `tournament_reschedule_responses`, `early_payout_requests`, `send_budget_requests`, `payouts`, `ledger`, `winner_entry_reminders`, `bug_reports`.

Every database function, trigger, RLS setting and policy in `003_functions_triggers.sql`, `004_rls.sql`, `005_bucket_policies.sql` and `006_payment_functions.sql`, and every view, is listed below with an action and why:

- **keep**: carried over with the same definition. For a function, the why names what it depends on (the columns it reads, the functions it calls) and why none of it changes. A trigger or policy is kept when its table and rule stay, even if the function it calls is rewritten.
- **rewrite**: rewritten for this schema. The why names what changes: a renamed or removed table, a column that moved or is gone, an enum value that is gone, a renamed or split permission key, or a change of behaviour.
- **rename**: the same body under a new name; its callers use the new name.
- **drop**: removed, usually with its table.
- **new**: not in today's migrations.

Their `GRANT` and `REVOKE` statements go with them, and the RBAC reference data in `007_rbac.sql` is rewritten to match the permission matrices in [Accounts and roles](#accounts-and-roles). Indexes use their own actions, listed under [Indexes](#indexes).

The function, trigger, RLS, policy and view lists are grouped by table, in the table order above, with removed tables last; `early_payout_requests` sits before `payouts`. A function sits with the table it works on, and a helper that works on no table with the first table that uses it. A renamed or split table's rows sit with its new table, a `storage.objects` policy with the table whose bucket it guards, and a view with the last table it reads.

### Indexes

The only indexes this schema keeps are the ones listed under each table's constraints: primary keys, unique constraints and the unique indexes named there. The unique constraints and unique indexes that are kept take the names this document gives them, so most are renamed from what `001_tables.sql` and `002_indexes.sql` call them today. An index is added back only when a real performance problem shows it is needed, with the query it serves, and is named `idx_<table>_<rule>`.

Every index in `002_indexes.sql`, in file order, and what happens to it:

- **keep**: the index stays under the name given, reworded where its columns moved or were renamed.
- **replace**: a different unique index in this schema takes over the rule, usually widened or moved to another table.
- **drop**: the index goes, with its table if the table is removed.

| table | index | action | why |
| --- | --- | --- | --- |
| `role_permissions` | `idx_role_permissions_permission` | drop | Tens of rows; the primary key `(role_id, permission_id)` serves the per-role lookup the permission checks make |
| `user_global_roles` | `idx_user_global_roles_role` | drop | A few rows; the primary key `(user_id, role_id)` serves the per-user check |
| `users` | `idx_users_email_active` | replace with `uq_users_email` | One account per address; a deactivated account keeps its address until it is purged, so its owner can sign in to bring it back (#1051) |
| `users` | `idx_users_email_canonical_active` | replace with `uq_users_email_canonical` | One account per mailbox (#286), deactivated accounts included |
| `player_profiles` → `players` / `player_details` | `player_profiles_fide_id_key` | replace with `uq_players_fide_id` | `fide_id` moves to `players`; a plain unique constraint already lets any number of rows leave it NULL, so the partial index isn't needed |
| `player_profiles` → `players` / `player_details` | `player_profiles_mcf_id_key` | replace with `uq_player_national_rating_ids_verified` | `mcf_id` becomes a row per country in `player_national_rating_ids`: a verified national rating id is unique within its federation |
| `guardianships` | `idx_guardianships_dependent` | drop | `uq_guardianships_one_active` finds a player's active guardianship and `uq_guardianships_pair` serves the acts-for check; revoked rows are read rarely |
| `guardianships` | `uq_guardianships_one_active_helper` | replace with `uq_guardianships_one_active` | Widens from one active helper to one active guardianship of any method (#1037) |
| `helper_invitations` | `idx_helper_invitations_pending` | keep as `uq_helper_invitations_one_pending` | One pending invitation per player and mailbox; now on `canonical_email(target_email)`, so two spellings of one address count as one |
| `helper_invitations` | `idx_helper_invitations_player` | drop | `uq_helper_invitations_one_pending` leads with `player_user_id` for the pending ones, and a player has a handful of invitations in all |
| `account_claims` (table removed) | `uq_account_claims_one_pending` | drop | Table removed; `account_handover` has its own `uq_account_handover_one_pending` |
| `account_claims` (table removed) | `idx_account_claims_guardian` | drop | Table removed |
| `organizations` | `idx_organizations_name_active` | keep as `uq_organizations_name_active` | Approved organizations that aren't deleted have unique names, case ignored (#582); the predicate reads `approved_at IS NOT NULL` now that `approval_status` is gone |
| `organization_application_events` → `organization_applications` | `idx_org_application_events_org` | drop | Now one row per submission; an organization has a few, and `uq_organization_applications_one_active` finds the open one |
| `organization_bank_accounts` | `uniq_active_bank_account_per_org` | keep as `uq_organization_bank_accounts_active` | One current account per organization; changing details inserts a new row, which forces a new check |
| `organization_bank_accounts` | `uniq_active_bank_destination` | keep as `uq_organization_bank_accounts_destination` | Two organizations can't be paid into the same account (payout redirection) |
| `organization_bank_accounts` | `idx_bank_accounts_chip_id` | drop | Correlation fallback on a small table, a few rows per organization |
| `player_bank_accounts` (table removed) | `uniq_active_bank_account_per_player` | drop | Table removed: no prize money goes through the platform |
| `player_bank_accounts` (table removed) | `idx_player_bank_accounts_chip_id` | drop | Table removed |
| `sensitive_data_consents` | `idx_sensitive_data_consents_latest` | drop | With player bank accounts gone the consent check runs only on an OKU card upload, and a player has a few rows; withdrawal is a column on the grant, so the newest-row lookup it served is gone |
| `organization_documents` | `idx_org_documents_org` | drop | An organization has a few documents, read when its application is reviewed |
| `organization_memberships` → `organization_staff` | `idx_org_memberships_user` | drop | The primary key `(organization_id, user_id)` serves the per-organization permission check; listing a user's organizations scans a small table |
| `organization_invitations` | `uq_org_invitations_pending` | keep as `uq_organization_invitations_one_pending` | One pending invitation per organization and mailbox; now on `canonical_email(email)` |
| `organization_invitations` | `idx_organization_invitations_pending_canonical` | drop | Small table; a user's pending invitations can be found by a scan |
| `tournaments` | `idx_tournaments_status_start` | drop | Tournaments number in the thousands for years, which the listing can scan |
| `tournaments` | `idx_tournaments_published_end_desc` | drop | Same, for the archive (#620) |
| `tournaments` | `idx_tournaments_organizer` | drop | Same, for an organizer's dashboard |
| `tournaments` | `idx_tournaments_status_end` | drop | Read by the daily payout run, which can afford a scan |
| `tournaments` | `idx_tournaments_beneficiary` | drop | `beneficiary_organization_id` moves to `tournament_details`, and nominations are rare |
| `tournaments` | `tournaments_slug_key` | keep as `uq_tournaments_slug` | Public URL slug; NULL while a draft, so drafts don't collide |
| `tournaments` | `uq_tournaments_name_published` | add | No two published tournaments share a name, case ignored, past ones included |
| `registrations` | `idx_registrations_player` | drop | `uq_registrations_player_tournament` leads with `player_id`, so it serves a player's registrations |
| `registrations` | `idx_registrations_tournament_status` | drop | Volumes don't need it yet; the participant list and capacity count read it, so it is the likeliest to come back |
| `tournament_cancellation_requests` | `uniq_pending_cancellation_per_tournament` | replace with `uq_tournament_cancellation_requests_not_rejected` | Widens to pending or approved: no new request while one is pending or once one is approved |
| `tournament_cancellation_requests` | `idx_cancellation_requests_status` | drop | Admin review queue over a small table |
| `tournament_reschedule_requests` | `uniq_pending_reschedule_per_tournament` | replace with `uq_tournament_reschedule_requests_not_rejected` | Widens to pending or approved: a tournament is rescheduled at most once |
| `tournament_reschedule_requests` | `idx_reschedule_requests_status` | drop | Admin review queue over a small table |
| `tournament_reschedule_requests` | `idx_reschedule_requests_tournament` | drop | `uq_tournament_reschedule_requests_not_rejected` leads with `tournament_id` for the requests that count; rejected ones are read rarely |
| `tournament_reschedule_choices` → `tournament_reschedule_responses` | `idx_reschedule_choices_registration` | drop | The primary key `(request_id, registration_id)` serves the per-request reads |
| `commission_rates` | `idx_commission_rates_effective` | drop | One row per scheduled change, a handful in all |
| `audit_logs` | `idx_audit_logs_table_record` | drop | Read only by the admin audit view; add back with that query once the table is large |
| `audit_logs` | `idx_audit_logs_org` | drop | Same; an organization delete that sets `organization_id` NULL is rare |
| `audit_logs` | `idx_audit_logs_changed_by` | drop | Same; the account purge that sets `changed_by` NULL is a daily job |
| `audit_logs` | `idx_audit_logs_created_at` | drop | Read by the daily prune, which can afford a scan |
| `audit_logs` | `idx_audit_logs_table_created` | drop | Same |
| `checkout_attempts` | `idx_checkout_attempts_chip_purchase` | keep as `uq_checkout_attempts_gateway_transaction` | One attempt per CHIP purchase, so a webhook settles exactly one |
| `checkout_attempts` | `idx_checkout_attempts_tournament_status` | drop | Per-tournament reads can scan while purchases are few |
| `checkout_attempts` | `idx_checkout_attempts_payer` | drop | A payer's own history; the restrict check on account delete runs only in the purge |
| `payments` | `idx_payments_registration` | drop | `registrations.current_payment_id` points at the current line; older lines are read rarely |
| `payments` | `idx_payments_checkout_attempt` | drop | Settling a purchase reads its lines once per webhook; a scan is fine while payments are few |
| `payments` | `idx_payments_payout_summary` | drop | Its columns are gone: `payments` has no `status`, `type` or `organization_id`, and what an organizer is owed is summed from `ledger` |
| `payments` | `idx_payments_chargeback` | drop | Column removed: a chargeback points at its purchase (`chargebacks.checkout_attempt_id`) and its lines are on `ledger` |
| `payments` | `uniq_paid_refund_per_registration` | drop | Refunds aren't `payments` rows any more |
| `refunds` | `uniq_refund_per_registration` | replace with `idx_refunds_payment` | A line can have several refunds (#1281); `trg_refunds_amount` caps their sum |
| `refunds` | `idx_refunds_created_by` | new | Clearing the admin when their account is purged (#1281) |
| `refunds` | `idx_refunds_checkout_refund` | new | The refunds of a `checkout_refunds` row (#1258) |
| `checkout_refunds` | `idx_checkout_refunds_checkout_attempt` | new | A checkout's refunds: grouping, and matching CHIP's events (#1258) |
| `refunds` | `idx_refunds_chip_refund_id` | drop | Refunds happen only on a cancellation or a date change, so the table stays small |
| `payouts` | `uniq_payouts_chip_send_instruction` | keep as `uq_payouts_gateway_payout` | One payout per CHIP Send instruction, so a webhook settles exactly one |
| `payouts` | `uniq_early_payout_seq_per_tournament` | replace with `uq_early_payout_requests_seq` | Early requests move to `early_payout_requests`, and the two-slot cap goes with them |
| `payouts` | `uniq_live_early_payout_per_tournament` | replace with `uq_early_payout_requests_one_pending` and `uq_payouts_live_early_per_tournament` | It covered both a request awaiting review and an early payout in flight; each table now holds its half |
| `payouts` | `uniq_automatic_payout_per_tournament` | keep as `uq_payouts_automatic_per_tournament` | One automatic payout in progress per tournament; `queue_payout`'s `ON CONFLICT` targets it. `kind = 'automatic'` becomes `early_payout_request_id IS NULL` |
| `payouts` | `idx_payouts_org_status` | drop | One or two payouts per tournament, so an organization's list scans a small table; `organization_id` is gone, the recipient is `recipient_org_id` |
| `payouts` | `idx_payouts_recipient_status` | drop | Same, on `recipient_org_id` |
| `payouts` | `idx_payouts_pending_review` | drop | Column removed: review moves to `early_payout_requests` |
| `payouts` | `idx_payouts_in_flight` | drop | `updated_at` is gone, and few payouts are in flight at once |
| `prize_fundings` (table removed) | `uniq_prize_fundings_chip_purchase` | drop | Table removed: no prize money goes through the platform |
| `prize_fundings` (table removed) | `idx_prize_fundings_tournament` | drop | Table removed |
| `prize_fundings` (table removed) | `idx_prize_fundings_unlinked` | drop | Table removed |
| `prize_returns` (table removed) | `idx_prize_returns_tournament` | drop | Table removed: no prize money goes through the platform |
| `prize_returns` (table removed) | `idx_prize_returns_funding` | drop | Table removed |
| `prize_returns` (table removed) | `idx_prize_returns_open` | drop | Table removed |
| `prize_returns` (table removed) | `uniq_prize_return_chip_refund` | drop | Table removed |
| `chargebacks` | `idx_chargebacks_tournament` | drop | Chargebacks are rare |
| `chargebacks` | `idx_chargebacks_purchase` | drop | Rare; the webhook finds a dispute by `uq_chargebacks_gateway_chargeback_id` |
| `prize_awards` (table removed) | `uniq_prize_awards_chip_send_instruction` | drop | Table removed: no prize money goes through the platform |
| `prize_awards` (table removed) | `uniq_live_prize_award` | drop | Table removed |
| `prize_awards` (table removed) | `idx_prize_awards_tournament` | drop | Table removed |
| `prize_awards` (table removed) | `idx_prize_awards_player` | drop | Table removed |
| `prize_awards` (table removed) | `idx_prize_awards_pending_review` | drop | Table removed |
| `prize_awards` (table removed) | `idx_prize_awards_in_flight` | drop | Table removed |
| `tournament_winners` → `tournament_prizes` | `uniq_tournament_winner` | replace with `uq_tournament_prizes_placement` and `uq_tournament_prizes_one_per_player` | The winner is a column on the prize: one prize per placement, and one prize per player per tournament (#901) |
| `tournament_winners` → `tournament_prizes` | `idx_tournament_winners_player` | drop | A player's prizes are few, read on their profile, over a small table |
| `bug_reports` | `idx_bug_reports_user` | drop | A user's own reports, read rarely |
| `bug_reports` | `idx_bug_reports_unfiled` | drop | Support's queue of unfiled reports, over a small table |

### Functions

| table | function | file | usage/purpose | action | why |
| --- | --- | --- | --- | --- | --- |
| `users` | `canonical_email` | `001_tables.sql` | The mailbox an address reaches (lower-cased, `+tag` dropped, Gmail dots folded), so variants count as one account (#286) | keep | A string function of the address alone (lower-case, drop the `+tag`, fold Gmail dots); the one-account-per-mailbox rule (#286) stays, and no table, enum or key it relies on changes |
| `users` | `update_updated_at_column` | `003_functions_triggers.sql` | Trigger: sets `updated_at` to `now()` on every update | keep | Only sets `NEW.updated_at`; every table it runs on in this schema has an `updated_at` column |
| `users` | `malaysia_today` | `003_functions_triggers.sql` | Today's date in Malaysia | drop | Age checks use the server's date (`current_date`, UTC on Supabase) instead of one country's, so they hold once the platform expands beyond Malaysia |
| `users` | `eighteenth_birthday` | `003_functions_triggers.sql` | The date a person turns 18 (a 29 February birth turns 18 on 1 March). Callers compare it with `current_date`, the server's date (UTC), so a person counts as 18 from 00:00 UTC that day | keep | Date arithmetic on its argument, with no clock or timezone: the age-18 rule and the 29 February case stay. Only its callers change, from `malaysia_today` to `current_date`; the app's copy (`isUnderAdultAge` in `src`) must compare in UTC too |
| `users` | `handle_new_user` | `003_functions_triggers.sql` | Auth signup trigger: creates the `users` row and the player profile | rewrite | `player_profiles` is now `players` / `player_details`; `account_claims` is removed; `users` loses `terms_version` and `terms_accepted_at`; calls `link_claimed_account`, which is dropped; uses `current_date` instead of `malaysia_today`, which is dropped |
| `users` | `lower_users_email` | `003_functions_triggers.sql` | Trigger: lower-cases `users.email` on every write | keep | Reads `users` (`email`), and every column it uses stays |
| `users` | `email_registered` | `003_functions_triggers.sql` | Whether an account, live or deactivated, already uses the mailbox an address reaches; asked by signup | rewrite | Counts deactivated accounts too, as the unique indexes do: their owner signs in rather than signing up again. Calls `canonical_email`, which is kept |
| `users` | `reactivate_account_on_sign_in` | — | Trigger: a sign-in (a new `auth.users.last_sign_in_at`) clears the account's `deleted_at`, unless the account is closed (#1050), and queues the "cancelled" email (#1052) | new | Cancelling a deletion by signing in (#1051), in the database so every sign-in method is covered |
| `users` | `app_user_id` | `003_functions_triggers.sql` | The caller's `users.id`, or NULL; used in policies | drop | `users.id` is the Supabase Auth id (#1000), so it is `auth.uid()` behind an extra lookup on `users` (#1049). Every caller compares it with a column that references `users(id)`, which only matches an existing account anyway, and it doesn't check `deleted_at`. Callers use `(select auth.uid())`, which Postgres evaluates once per statement |
| `users` | `end_guardianships_on_account_deletion` | – | Trigger: on an account's first `deleted_at`, refuses while its owner is the guardian of an active dependent, and otherwise revokes the guardianships over their own player | new | A dependent isn't left without a guardian, and a helper's access ends when the deletion starts, not 30 days later (#1040) |
| `users` | `account_deletion_blocker` | – | What has to be settled before an account can be deleted, or NULL | new | One rule for starting a deletion and for the purge (#1050) |
| `users` | `start_account_deletion` | – | Trigger: on an account's first `deleted_at`, refuses while `account_deletion_blocker` names something, withdraws the user's applications for organizations never approved, ends their sessions, and queues the "requested" email (#1052) | new | The purge rarely finds anything in flight (#1050) |
| `account_deletion_emails` | `claim_account_deletion_emails` | – | Takes and returns the emails waiting, all or one user's, once each | new | Added in #1052 |
| `users` | `accounts_due_for_purge` | – | The accounts whose deletion started 30 days ago or more, and what holds each back | new | The account purge's list (#1050) |
| `users` | `purge_account` | – | Deletes one due account, or closes it if it has paid, with its audit history | new | One transaction, checked again under lock (#1050) |
| `user_global_roles` | `assert_platform_permission` → `assert_global_permission` | `003_functions_triggers.sql` | Raises unless the acting user (passed in by a server-only function) holds a platform permission | rename | Matches the other global-permission functions (`has_global_permission`, `has_global_permission_for_user`); the body stays: passes the acting user and the key to `has_global_permission_for_user`, which is kept, and raises on false; the key is an argument, so the new single-action keys need no change here |
| `user_global_roles` | `has_global_permission_for_user` | `003_functions_triggers.sql` | Whether a given user holds a platform permission (server-only) | keep | Reads `permissions` (`id`, `key`), `role_permissions` (`role_id`, `permission_id`) and `user_global_roles` (`user_id`, `role_id`), and every column it uses stays; the permission key is an argument, so the new keys need no change here |
| `user_global_roles` | `has_global_permission` | `003_functions_triggers.sql` | Whether the caller holds a platform permission; used in policies | rewrite | Calls `app_user_id`, which is dropped: passes `(select auth.uid())` and the key to `has_global_permission_for_user`, which is kept; the key is an argument, so the new single-action keys need no change here |
| `user_global_roles` | `list_global_permission_holders` | `003_functions_triggers.sql` | Every live account holding a platform permission, to alert when something needs an admin | rewrite | `player_profiles` is now `players` / `player_details` |
| `fide_ratings` | `current_fide_rating` | `003_functions_triggers.sql` | A player's latest FIDE rating month, as a PostgREST computed relationship | rewrite | `player_profiles` is now `players` / `player_details`; `fide_ratings` loses `fide_id` |
| `player_national_rating_ids` | `current_mcf_rating` → `current_national_rating` | `003_functions_triggers.sql` | The latest rating month of a player's verified national rating id, as a PostgREST computed relationship | rewrite | Takes a `player_national_rating_ids` row (#1247); `mcf_ratings` is now `national_ratings` / `national_players` |
| `players` | `player_account_is_deleted` | — | Whether the account behind a player is soft-deleted; used by the `players` policy, since visitors can't read `users` | new | Only platform admins see the player of a soft-deleted account |
| `players` | `public_player_facts` | – | A player's age and how many tournaments they have joined, for their public profile | new | Added in #966, for `anon` too: `player_details` and `registrations` are private. No row for a deleted account |
| `players` | `assign_mct_id` | – | Trigger: gives a player their MCT ID when their nationality is first saved, and keeps it fixed | new | Added in #1260. SECURITY DEFINER: whoever saves the nationality can't read `mct_id_counters` |
| `players` | `app_player_id` | `003_functions_triggers.sql` | The caller's own player id, or NULL | rewrite | `player_profiles` is now `players` / `player_details` |
| `players` | `self_managed_minor` | `006_payment_functions.sql` | Whether a player with their own account is under 18 (#711) | rewrite | `player_profiles` is now `players` / `player_details`; uses `current_date` instead of `malaysia_today`, which is dropped |
| `player_details` | `check_player_has_details` | – | Constraint trigger (`trg_players_has_details`): every player has a `player_details` row, checked at commit | new | The profile is split in two, and the two rows are written together |
| `player_details` | `guard_player_details_contact_email` | – | Trigger: `contact_email` is set only while the player has no account | new | The rule spans `players` and `player_details`, so it can't be a CHECK (#712) |
| `oku_verifications` | `oku_verified` | — | Whether a player's OKU card is `approved`; a PostgREST computed field on `players` | new | Returns only the boolean, never the row. `SECURITY DEFINER` and `LANGUAGE sql`, so it reads `oku_verifications` past its RLS. `anon` and `authenticated` get `false` about anyone they can't act for (#1180) |
| `sensitive_data_consents` | `has_sensitive_data_consent` | `003_functions_triggers.sql` | Whether consent to hold a category of sensitive data is in force for a player (#451) | rewrite | `sensitive_data_consents` loses `granted` |
| `sensitive_data_consents` | `record_sensitive_data_consent` | `003_functions_triggers.sql` | Records a grant or withdrawal of sensitive-data consent | rewrite | `player_profiles` is now `players` / `player_details`; `sensitive_data_consents` loses `granted` |
| `sensitive_data_consents` | `guard_consent_immutable` | `003_functions_triggers.sql` | Trigger: refuses changes to a consent row | rewrite | Withdrawing sets `withdrawn_at`, `withdrawn_by` and `withdrawn_on_behalf_basis` on the grant, so the guard lets that one update through |
| `sensitive_data_consents` | `check_sensitive_data_consent_basis` | – | Trigger: the on-behalf basis is NULL exactly when someone consents, or withdraws, for their own player | new | Checked when it's recorded; deleting either account later doesn't recheck it |
| `guardianships` | `can_act_for` | `003_functions_triggers.sql` | Whether the caller is the player or holds an active guardianship of them; used by policies and checks | rewrite | Calls `app_user_id`, which is dropped, so it compares `guardian_user_id` with `(select auth.uid())`; reads `guardianships` (`guardian_user_id`, `dependent_player_id`, `status`), and every column it uses stays; calls `app_player_id`, which is rewritten but keeps its signature |
| `guardianships` | `enforce_guardianship_limit` | `003_functions_triggers.sql` | Trigger: a guardian holds at most 10 active guardianships | keep | Reads `users` and `guardianships` (`id`, `guardian_user_id`, `status`), and every column it uses stays |
| `guardianships` | `enforce_helper_guardian_exclusive` | `003_functions_triggers.sql` | Trigger: someone who has a helper cannot act for others (#834) | rewrite | `player_profiles` is now `players` / `player_details` |
| `guardianships` | `end_helper_guardianship` | `003_functions_triggers.sql` | The player or the helper ends a helper guardianship | rewrite | `player_profiles` is now `players` / `player_details` |
| `guardianships` | `create_dependent` | `003_functions_triggers.sql` | A guardian creates a dependent: a player with no login and a guardianship (#712) | rewrite | `player_profiles` is now `players` / `player_details`; uses `current_date` instead of `malaysia_today`, which is dropped; takes the identity document, which is required (#1037) |
| `guardianships` | `revoke_dependent` | `003_functions_triggers.sql` | A guardian stops acting for a dependent | keep | Reads `guardianships` (`guardian_user_id`, `dependent_player_id`, `revoked_at`), `tournaments` (`id`, `name`, `timezone`, `start_date`, `end_date`, `status`) and `registrations` (`id`, `player_id`, `tournament_id`, `status`), and every column it uses stays |
| `guardianships` | `minor_guardianship_aged_out` | `003_functions_triggers.sql` | Whether a minor-basis guardianship has passed the dependent's 18th birthday (#721) | rewrite | Compares `eighteenth_birthday` of its date of birth with `current_date` instead of `malaysia_today`, which is dropped |
| `guardianships` | `end_aged_out_minor_guardianships` | `003_functions_triggers.sql` | Revokes minor guardianships whose grace period after 18 is over | rewrite | `player_profiles` is now `players` / `player_details`; `account_claims` is removed; uses `current_date` instead of `malaysia_today`, which is dropped |
| `guardianship_age_out_notices` | `claim_guardianship_age_out_notices` | `003_functions_triggers.sql` | Records and returns the age-out notices due today, once each | rewrite | `player_profiles` is now `players` / `player_details`; uses `current_date` instead of `malaysia_today`, which is dropped |
| `helper_invitations` | `assert_email_shaped` | `003_functions_triggers.sql` | Raises `INVALID_EMAIL` unless the value is shaped like an email address | keep | A regex check on its argument; still called by `create_helper_invitation` and the account handover |
| `helper_invitations` | `create_helper_invitation` | `003_functions_triggers.sql` | A player invites a helper (#719) | rewrite | `player_profiles` is now `players` / `player_details`; `helper_invitations` loses `last_sent_at` |
| `helper_invitations` | `accept_helper_invitation` | `003_functions_triggers.sql` | The helper accepts and the guardianship is created | rewrite | `player_profiles` is now `players` / `player_details`; `helper_invitations` loses `responded_by` |
| `helper_invitations` | `decline_helper_invitation` | `003_functions_triggers.sql` | Anyone with the token declines a helper invitation | rewrite | `helper_invitations` loses `responded_by` |
| `helper_invitations` | `revoke_helper_invitation` | `003_functions_triggers.sql` | The player withdraws a pending helper invitation | rewrite | `helper_invitations` loses `responded_by` |
| `account_handover` | `start_account_handover` | — | A guardian starts handing a dependent's record over to the player (#720), or renews the pending handover | new | One transaction, so the pending link still works when a new one can't be started. The same mailbox renews the row (new token, 72 more hours); another revokes it and starts a new one. Server-only; replaces `create_account_claim` |
| `account_handover` | `accept_account_handover` | — | The player accepts a handover: their record moves onto the login just made for them, the guardianship becomes `claimed` and the Terms are recorded | new | One transaction, so a failure leaves nothing half-moved. Repeating it for the same login is a no-op. Server-only; takes the emailed token's hash, the login and the Terms version |
| `organizations` | `assert_org_name_available` | `003_functions_triggers.sql` | Raises `NAME_TAKEN` when an approved organization already uses the name | rewrite | `organizations` loses `approval_status` |
| `organizations` | `track_organization_partnership_end` | `003_functions_triggers.sql` | Trigger: keeps an organization's partnership end date in step (#669) | drop | `organizations` loses `partnership_ended_at`: an organization's documents are purged 6 months after its `deleted_at` (30 days if it never published a tournament), so ending a partnership is a soft delete |
| `organizations` | `end_organization_partnership` | `003_functions_triggers.sql` | Records the end of an organization's partnership | drop | `organizations` loses `partnership_ended_at`: an organization's documents are purged 6 months after its `deleted_at` (30 days if it never published a tournament), so ending a partnership is a soft delete |
| `audit_logs` | `redact_jsonb_columns` | `003_functions_triggers.sql` | Masks listed keys of an audit snapshot down to their last 4 characters | keep | Masks whatever keys it is given; which tables and columns are masked is decided by `redact_audit_snapshot`, which is rewritten |
| `audit_logs` | `redact_jsonb_filenames` | `003_functions_triggers.sql` | Masks file names and storage paths in an audit snapshot | keep | Masks whatever keys it is given; which columns are paths is decided by `redact_audit_snapshot`, which is rewritten |
| `audit_logs` | `redact_audit_snapshot` | `003_functions_triggers.sql` | Decides which columns of each audited table are masked in its snapshot | rewrite | `player_profiles` is now `players` / `player_details`; `account_claims` is removed; `player_bank_accounts` is removed; masks `player_details.id_hash` (#1037) |
| `audit_logs` | `audit_trigger_func` | `003_functions_triggers.sql` | Trigger: writes the before/after snapshot of an audited row to `audit_logs` | rewrite | Masks sensitive columns in `old_data` and `new_data` (see [audit_logs](#audit_logs)) |
| `audit_logs` | `anonymise_jsonb_except` | `003_functions_triggers.sql` | Strips every key of a snapshot except the listed ones | keep | Keeps whatever keys it is given; which keys survive is decided by `purge_account_audit_logs` |
| `audit_logs` | `anonymise_user_audit_logs` → `purge_account_audit_logs` | `003_functions_triggers.sql` | Deletes a purged account's audit history, except money records, which it anonymises (#503) | rewrite | Used to anonymise everything and delete nothing. In the files of `payments`: it needs to know which registrations were paid |
| `audit_logs` | `audit_log_retention` | `003_functions_triggers.sql` | How long audit rows of each table are kept (#507) | drop | One period for every table, so `prune_audit_logs` holds it |
| `audit_logs` | `prune_audit_logs` | `003_functions_triggers.sql` | Deletes audit rows past retention in batches, dry run by default (cron) | rewrite | Every row goes after 1 year; money rows were never deleted |
| `payments` | `registration_was_paid` | — | Whether a registration was ever confirmed; decides whether deleting an account deletes its audit rows | new | A line on a `paid` checkout attempt. A free entry settles as `paid` too |
| `audit_logs` | `audit_logs_storage` | `003_functions_triggers.sql` | The size of `audit_logs`, for monitoring | keep | Reads only the size of `audit_logs`, which stays |
| `organizer_agreement_acceptances` | `current_organizer_agreement_version` | `003_functions_triggers.sql` | The current Organizer Agreement version (SQL twin of the app constant) | keep | Returns the agreement version date, which changes with the agreement, not with the schema |
| `terms_acceptances` | `guard_append_only` | — | Trigger: refuses UPDATE and DELETE on an append-only table, except by a foreign key action, or a DELETE by a purge that sets `app.append_only_purge` for its transaction | new | Shared by `terms_acceptances`, `organizer_agreement_acceptances`, `organization_pricing_plans` and `ledger` |
| `terms_acceptances` | `check_terms_acceptance_basis` | – | Trigger: `on_behalf_basis` is NULL exactly when someone accepts for their own player | new | Checked on insert only, as the table is append-only |
| `organization_applications` | `create_organization_application` | `003_functions_triggers.sql` | Creates the organization, its documents and its agreement acceptance in one transaction; refuses more than 10 documents (#1055) | rewrite | `organization_application_events` is now `organization_applications`; `organizations` loses `agreement_version`, `agreement_accepted_at`, `agreement_accepted_by` and `approval_status`; `past_tournament_refs`, `entity_type` and `registration_number` move from `organizations` to `organization_applications`; `organization_documents` loses `doc_type`; type `org_document_type` is gone; enum value `'submitted'` is gone; calls `set_organization_registered_name`, which is dropped |
| `organization_applications` | `resubmit_organization_application` | `003_functions_triggers.sql` | Amends a rejected application and sends it back for review (#582) | rewrite | `organization_application_events` is now `organization_applications`; `organizations` loses `agreement_version`, `agreement_accepted_at`, `agreement_accepted_by`, `approval_status` and `rejection_reason`; `past_tournament_refs`, `entity_type`, `registration_number`, `reviewed_by` and `reviewed_at` move from `organizations` to `organization_applications`; `organization_documents` loses `doc_type`; type `org_document_type` is gone; enum value `'resubmitted'` is gone; calls `set_organization_registered_name`, which is dropped |
| `organization_applications` | `review_organization_application` | `003_functions_triggers.sql` | Approves or rejects an application; approval makes the applicant owner | rewrite | `organization_application_events` is now `organization_applications`; `organization_memberships` is now `organization_staff`; `organizations` loses `approval_status`; `reviewed_by` and `reviewed_at` move from `organizations` to `organization_applications`; type `org_application_event` is gone; checks `platform.manage`, now `platform.org_application.review`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `organization_applications` | `guard_organization_application_review` | – | Trigger: refuses DELETE, and any UPDATE except a pending application's review columns | new | One row per submission, so a reviewed one is evidence. Foreign key actions still pass |
| `organization_pricing_plans` | `set_organization_pricing_plan` | — | Changes an approved organization's pricing plan, to correct a review or to grant or withdraw the sports-body plan | new | Appends an `organization_pricing_plans` row with the reason, which is required (#1063); checks `platform.org_pricing_plan.update` on the acting admin (`assert_global_permission`) |
| `organization_bank_accounts` | `set_organization_bank_account` | `003_functions_triggers.sql` | The only write path for an organization's payout account: supersedes the active row, forcing a new check | rewrite | `organization_bank_accounts` loses `verified_at`; checks `bank_account.manage`, now `bank_account.replace` |
| `organization_bank_accounts` | `settle_bank_account_verification` | `006_payment_functions.sql` | Records CHIP Send's verdict on a registered payout account | rewrite | `player_bank_accounts` is removed. Lists the fee of a registration we hadn't recorded since #1283 |
| `organization_bank_accounts` | `record_bank_account_registration` | `0096_organization_bank_accounts_functions.sql` | Saves CHIP's id for an account and lists its verification fee as pending | new | Added in #1283. Server-only |
| `organization_bank_accounts` | `review_bank_account_name` | `006_payment_functions.sql` | An admin confirms or rejects a bank account whose holder name mismatched (#374) | rewrite | `player_bank_accounts` is removed; checks `platform.manage`, now `platform.bank_account.review`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `organization_bank_accounts` | `organization_bank_account_status` | – | The status and rejection reason of an organization's active account, for any of its staff | new | Added in #966: the dashboard warns every member that payouts can't land, but the account itself needs `bank_account.read` |
| `organization_documents` | `assert_org_entity_documents` | `003_functions_triggers.sql` | Checks an application's documents match its entity type | rewrite | Enum values `'authorization_letter'`, `'identity_document'`, `'ros'` and `'ssm'` are gone |
| `organization_documents` | `organization_documents_due_for_purge` | `003_functions_triggers.sql` | Business documents past their retention, to delete | rewrite | Due 6 months after the organization's `deleted_at` (30 days if it never published), or 30 days after its latest application was rejected, instead of a year after `partnership_ended_at`; no holds, but an unsettled payout or an open chargeback still keeps them |
| `organization_staff` | `assert_org_permission` | `003_functions_triggers.sql` | Raises unless the acting user holds a permission in an organization | keep | Passes the acting user, the organization and the key to `has_org_permission_for_user`, which is rewritten for `organization_staff` but keeps its signature; the key is an argument, so the new single-action keys need no change here |
| `organization_staff` | `has_org_permission_for_user` | `003_functions_triggers.sql` | Whether a given user holds a permission in an organization (server-only) | rewrite | `organization_memberships` is now `organization_staff` |
| `organization_staff` | `has_org_permission` | `003_functions_triggers.sql` | Whether the caller holds a permission in an organization; used in policies | rewrite | Calls `app_user_id`, which is dropped: passes `(select auth.uid())`, the organization and the key to `has_org_permission_for_user`, which is rewritten for `organization_staff` but keeps its signature; the key is an argument, so the new single-action keys need no change here |
| `organization_staff` | `is_org_member` | `003_functions_triggers.sql` | Whether the caller is staff of an organization, in any role | rewrite | `organization_memberships` is now `organization_staff`; calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `organization_staff` | `assert_organization_single_owner` | `003_functions_triggers.sql` | Raises unless an organization with staff has exactly one owner (#960) | rewrite | `organization_memberships` is now `organization_staff` |
| `organization_staff` | `check_organization_single_owner` | `003_functions_triggers.sql` | Constraint trigger: runs the single-owner check at commit | rewrite | `organization_memberships` is now `organization_staff` |
| `organization_invitations` | `create_organization_invitation` | `003_functions_triggers.sql` | Invites an address to an organization, or refreshes its pending invitation | rewrite | `organization_memberships` is now `organization_staff`; `organizations` loses `approval_status`; `organization_invitations` loses `created_at` and `last_sent_at`; checks `org.invite`, now `staff.invite` |
| `organization_invitations` | `accept_organization_invitation_by_id` | `003_functions_triggers.sql` | The invitee accepts, signed in with the invited address | rewrite | `organization_memberships` is now `organization_staff`; `organizations` loses `approval_status`; `organization_invitations` loses `responded_by` |
| `organization_invitations` | `accept_organization_invitation` | `003_functions_triggers.sql` | Accepts from the emailed link (token) | keep | Reads `organization_invitations` (`id`, `token_hash`), and every column it uses stays; calls `accept_organization_invitation_by_id`, which is rewritten but keeps its signature |
| `organization_invitations` | `decline_organization_invitation_by_id` | `003_functions_triggers.sql` | The invitee declines from their own list | rewrite | `organization_invitations` loses `responded_by` |
| `organization_invitations` | `decline_organization_invitation` | `003_functions_triggers.sql` | Declines from the emailed link (token) | keep | Reads `organization_invitations` (`id`, `token_hash`), and every column it uses stays; calls `decline_organization_invitation_by_id`, which is rewritten but keeps its signature |
| `organization_invitations` | `revoke_organization_invitation` | `003_functions_triggers.sql` | The inviter withdraws a pending invitation | rewrite | `organization_invitations` loses `responded_by`; checks `org.invite`, now `staff.invite` |
| `organization_invitations` | `pending_organization_invitations_for_user` | `003_functions_triggers.sql` | Pending invitations sent to any address reaching the user's mailbox (#961) | keep | Reads `users` (`id`, `deleted_at`, `email_canonical`) and `organization_invitations` (`email`, `status`, `expires_at`), and every column it uses stays; calls `canonical_email`, which is kept. Unused since #966, where the invitee reads the table through its policy; to be dropped once no deployed version calls it |
| `commission_rates` | `commission_rate_at` | `006_payment_functions.sql` | The commission rate in effect at a moment | rewrite | Rates are per pricing plan and carry a minimum (`plan`, `min_cents`) |
| `commission_rates` | `min_paid_entry_cents` | — | The lowest a paid entry can cost | new | RM5: the floor for a paid entry fee and its early-bird price, and the ceiling for a plan's minimum commission |
| `commission_rates` | `schedule_commission_change` | `006_payment_functions.sql` | An admin schedules a commission change (#856) | rewrite | A change sets one plan's rate and minimum, the minimum at most `min_paid_entry_cents`; checks `platform.manage`, now `platform.commission.schedule`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `commission_rates` | `cancel_commission_change` | `006_payment_functions.sql` | An admin cancels a scheduled commission change | rewrite | Checks `platform.manage`, now `platform.commission.cancel`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `tournaments` | `meets_age_rule` | — | Whether a birth date meets a minimum and maximum age by the tournament's `age_cutoff`; used by `start_checkout` | new | One place for the age rule |
| `tournaments` | `guard_tournament_paid_fields` | `003_functions_triggers.sql` | Trigger: freezes the fields that define what players paid for once anyone has paid | rewrite | No `entry_fees` column; `replace_tournament_entry_fees` freezes the fees, early-bird and late columns included |
| `tournaments` | `count_taken_seats` | `003_functions_triggers.sql` | A tournament's taken seats: confirmed registrations plus live checkout holds, without those whose chargeback was closed as lost | rewrite | Reads `registrations` (`id`, `tournament_id`, `status`, `current_payment_id`), `checkout_attempts` (`id`, `status`, `due_at`) and `payments` (`id`, `checkout_attempt_id`), and every column it uses stays |
| `tournaments` | `assert_tournament_capacity` | `003_functions_triggers.sql` | Locks the tournament and raises when it is full | rewrite | No `max_participants` now means no limit, so it returns instead of refusing |
| `tournaments` | `guard_tournament_deadline_later` | – | Trigger: a published tournament's registration deadline only moves later, unless an approved reschedule moves it | new | Reads `status` and `registration_deadline` |
| `tournaments` | `guard_tournament_seats_taken` | `003_functions_triggers.sql` | Trigger: stops capacity dropping below the seats already taken | rewrite | Clearing `max_participants` removes the limit, so it is let through |
| `tournaments` | `guard_tournament_prizes_in_checkout` | `003_functions_triggers.sql` | Trigger: stops prize changes while checkouts are live on a platform-funded prize pool | drop | Organizers pay winners directly, no prize money through the platform |
| `tournaments` | `tournament_start_instant` | `003_functions_triggers.sql` | Midnight at the venue on the start date, as an instant | drop | Its only callers, `release_funded_tournament` and `cancel_unfunded_tournament`, are dropped with prize funding |
| `tournaments` | `tournament_is_archived` | `003_functions_triggers.sql` | Whether a tournament ended more than 30 days ago at its venue (#620) | keep | Date arithmetic on its arguments and the clock; the 30-day rule stays |
| `tournaments` | `search_archived_tournaments` | `003_functions_triggers.sql` | One page of archived tournaments, with filters and a total count | rewrite | `tournaments` loses `format_type`, `pairing_system` and `is_mcf_rated`; type `pairing_system` is gone; type `tournament_format_type` is gone |
| `tournaments` | `participates_in_tournament` | – | Whether the caller, or someone they act for, has a registration in a tournament, whatever its status; used in policies | new | Added in #966. SECURITY DEFINER, because the `registrations` policies read `tournaments` |
| `tournaments` | `registration_paused` | – | PostgREST computed field: whether registration is paused, without saying why | new | Added in #1186. SECURITY DEFINER, because the requests are private |
| `tournaments` | `tournament_end_instant` | `006_payment_functions.sql` | Midnight at the venue after the end date, as an instant | rewrite | `tournament_schedule_items` is now `tournament_schedules`; `tournament_schedules.ends_at` is now a wall-clock `timestamp`, so it is read `AT TIME ZONE tournaments.timezone` before it is compared with instants |
| `tournament_details` | `create_tournament_details` | – | Trigger: a new tournament gets its `tournament_details` row in the same statement | new | Clients can't write `tournament_details` |
| `tournament_details` | `check_tournament_has_details` | – | Constraint trigger (`trg_tournaments_has_details`): every tournament has a `tournament_details` row, checked at commit | new | Catches one whose row is missing anyway |
| `tournament_details` | `check_tournament_details_state` | – | Constraint trigger (`trg_tournament_details_commission_fixed`, `trg_tournament_details_published_by`): commission terms are set exactly when the tournament isn't a draft, and `published_by` only once `published_at` is | new | The rule spans `tournaments` and `tournament_details` |
| `tournament_details` | `guard_tournament_beneficiary_columns` | `003_functions_triggers.sql` | Trigger: stops a client write from setting the payout beneficiary | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details` |
| `tournament_details` | `nominate_payout_beneficiary` | `003_functions_triggers.sql` | Nominates another organization to receive a tournament's payout | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; checks `payout.request`, now `payout.beneficiary.nominate` |
| `tournament_details` | `accept_payout_nomination` | `003_functions_triggers.sql` | The nominee accepts a payout nomination | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; checks `payout.request`, now `payout.beneficiary.respond` |
| `tournament_details` | `decline_payout_nomination` | `003_functions_triggers.sql` | The nominee declines a payout nomination | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; checks `payout.request`, now `payout.beneficiary.respond` |
| `tournament_details` | `list_pending_payout_nominations` → `list_payout_nominations` | `006_payment_functions.sql` | Payout nominations of an organization, and whether each can still be accepted | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; `payments` loses `status`; `type` moves from `payments` to `ledger`; now `list_payout_nominations`, which signed-in users call directly: it checks `payout.beneficiary.respond` itself and also returns the status, the dates and the accepted nominations |
| `tournament_details` | `fix_tournament_commission_rate` | `006_payment_functions.sql` | Trigger: fixes a tournament's commission terms when it leaves draft | rewrite | `commission_rate` moves from `tournaments` to `tournament_details`; fixes the rate and minimum from the organization's pricing plan |
| `tournament_entry_fees` | `update_tournament` | — | The edit route's save when the fees, schedule or prizes change: the tournament's columns, `replace_tournament_entry_fees`, `replace_tournament_schedule` and `replace_tournament_prizes` in one transaction | new | Saved apart, a valid edit could be refused halfway, or half saved |
| `tournament_entry_fees` | `replace_tournament_entry_fees` | – | Replaces a tournament's entry fees with the list given, until its first registration | new | Fees are rows now, not a JSON column; checks `tournament.update` |
| `tournament_entry_fees` | `check_tournament_entry_fees` | – | Constraint trigger (`trg_tournament_entry_fees_standard`, `trg_tournament_entry_fees_age_cutoff`): a tournament that isn't a draft has a standard fee, and one with an age-based fee has an `age_cutoff` | new | The rule spans `tournaments` and `tournament_entry_fees` |
| `tournament_entry_fees` | `check_tournament_entry_fee_periods` | – | Constraint trigger (`trg_tournament_entry_fees_periods`): the early-bird price ends by the registration deadline, and the late price starts 24 to 72 hours before it, unless a published tournament's has already started | new | The rule spans `tournaments` and `tournament_entry_fees` |
| `tournament_entry_fees` | `shift_tournament_late_fees` | – | Trigger: moving the registration deadline moves the late price's start by the same amount, unless a published tournament's has already started | new | The deadline can still move after the fees are frozen |
| `tournament_entry_fees` | `entry_fees_without_validity` | `006_payment_functions.sql` | Entry fees with tier validity dates removed, for the reschedule guard | drop | Fees are `tournament_entry_fees` rows, frozen by `replace_tournament_entry_fees` |
| `tournament_entry_fees` | `shift_entry_fee_validity` | `006_payment_functions.sql` | Moves entry-fee tier validity dates by a number of days | drop | `review_tournament_reschedule` moves `tournament_entry_fees.early_bird_until` and `late_from` with the dates |
| `tournament_schedules` | `replace_tournament_schedule` | `003_functions_triggers.sql` | Replaces a tournament's whole schedule in one transaction (#524) | rewrite | `tournament_schedule_items` is now `tournament_schedules`; checks that the user has `tournament.update` |
| `tournament_schedules` | `check_tournament_schedule_dates` | — | Trigger: a published tournament's items stay inside its dates | new | Nothing checked a schedule against dates changed later |
| `tournament_schedules` | `check_tournament_deadline_before_schedule` | – | Constraint trigger (`trg_tournaments_deadline_before_schedule`): a published tournament's registration closes at least 1 hour before its first schedule item | new | The deadline may fall on the first day; the rule spans `tournaments` and `tournament_schedules` |
| `tournament_schedules` | `shift_tournament_schedule` | `003_functions_triggers.sql` | Trigger: moves the schedule with the start date | rewrite | `tournament_schedule_items` is now `tournament_schedules` |
| `tournament_prizes` | `results_final_on` | `003_functions_triggers.sql` | The first day a tournament's winners can no longer be corrected | rewrite | `end_date + 3`, so results are final from the 3rd day after the last day of play (was `+ 31`) |
| `tournament_prizes` | `replace_tournament_prizes` | – | Replaces a tournament's prizes with the list given. After the first payment they can only grow and a category keeps its `is_oku`, and once a prize has a winner they're frozen | new | Prizes are rows now, not JSON; checks `tournament.update` |
| `tournament_prizes` | `is_declared_prize` | `003_functions_triggers.sql` | Whether a tournament declares a given prize | drop | The `prize_id` foreign keys replace it |
| `tournament_prizes` | `record_tournament_winner` | `003_functions_triggers.sql` | An organizer records the winner of a prize (#831) | rewrite | `tournament_winners` is now `tournament_prizes`; `tournaments` loses `prizes`; calls `is_declared_prize`, which is dropped; calls `declared_prize_amount_cents`, which is dropped; checks `tournament.edit`, now `winner.update`; an OKU prize takes only a player whose card is `approved` (`winner_not_oku`, #1180) |
| `tournament_prizes` | `public_tournament_winners` | — | The winners a published tournament shows, for anyone | new | Clients can't read `winner` from the table (#1180). A prize whose winner was deleted, or is being deleted, comes back without a player (#1050). Leaves out the winner of an OKU prize unless their current health consent covers being named: not withdrawn, and given to a version from `OKU_PRIZE_CONSENT_SINCE` on |
| `tournament_prizes` | `remove_tournament_winner` | `003_functions_triggers.sql` | An organizer takes a recorded winner back | rewrite | `tournament_winners` is now `tournament_prizes`; checks `tournament.edit`, now `winner.update` |
| `tournament_prizes` | `declares_prizes` | `003_functions_triggers.sql` | Whether a prizes document declares any prize | rewrite | Prizes are `tournament_prizes` rows, not the `tournaments.prizes` jsonb it reads |
| `tournament_prizes` | `clear_prize_winner_entered_by` | — | Trigger: clears `winner_entered_by` when `winner` is cleared | new | Deleting a player clears only `winner`, which `chk_tournament_prizes_winner_entered_by` would refuse |
| `tournament_prizes` | `tournaments_awaiting_winners` | `003_functions_triggers.sql` | Published tournaments with prizes still waiting for winners (#832) | rewrite | `prize_awards` is removed; `tournament_winners` is now `tournament_prizes`; `tournaments` loses `prizes` |
| `tournament_prizes` | `declared_prize_total_cents` | `006_payment_functions.sql` | Total prize money in a prizes document | drop | Organizers pay winners directly, no prize money through the platform |
| `tournament_prizes` | `declared_prize_amount_cents` | `006_payment_functions.sql` | The declared amount of one prize | drop | Organizers pay winners directly, no prize money through the platform |
| `tournament_cancellation_requests` | `review_tournament_cancellation` | `003_functions_triggers.sql` | Approves or rejects a cancellation request; approval cancels and queues every refund | rewrite | Queues each refund with its line (`refunds.payment_id`) instead of an amount; checks `platform.manage`, now `platform.tournament_cancellation.review`; calls `assert_global_permission`, the new name of `assert_platform_permission`; refuses to approve once the tournament has started (#1186) |
| `tournament_cancellation_requests` | `close_started_tournament_requests` | – | Rejects cancellation and new-dates requests still pending when their tournament starts (daily job) | new | Added in #1186. Returns them once each, so each organization gets one email |
| `tournament_request_reminders` | `claim_tournament_request_reminders` | – | Records and returns the reminders to admins due now, once each | new | Added in #1186 |
| `tournament_reschedule_requests` | `review_tournament_reschedule` | `006_payment_functions.sql` | An admin approves or rejects a reschedule request (#592) | rewrite | `tournament_reschedule_choices` is now `tournament_reschedule_responses`; `tournaments` loses `entry_fees`; `payments` loses `status`; `type` moves from `payments` to `ledger`; calls `shift_entry_fee_validity`, which is dropped; checks `platform.manage`, now `platform.tournament_reschedule.review`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `registrations` | `check_tournament_capacity` | `003_functions_triggers.sql` | Trigger: runs the capacity check when a registration is inserted | keep | Reads `registrations` (`tournament_id`), and every column it uses stays; calls `assert_tournament_capacity`, which is kept |
| `registrations` | `get_participant_counts` | `003_functions_triggers.sql` | Participant counts for many tournaments at once, without those whose chargeback was closed as lost (tournament list API) | rewrite | Reads `registrations` (`tournament_id`, `status`), and every column it uses stays |
| `registrations` | `guard_withdrawn_registration` | `003_functions_triggers.sql` | Trigger: a withdrawn registration is final (#592) | keep | Reads `registrations` (`player_id`, `status`, `current_payment_id`), and every column it uses stays |
| `checkout_attempts` | `checkout_hold_interval` | `003_functions_triggers.sql` | How long a checkout holds its seats (#1003) | keep | Returns the 10-minute hold, which stays |
| `checkout_attempts` | `assert_participant_not_self_managed_minor` | `006_payment_functions.sql` | Raises `UNDER_18` for a self-managed minor at checkout | keep | Raises when `self_managed_minor` says so; that function is rewritten for `players` but keeps its signature |
| `checkout_attempts` | `assert_payer_acts_for` | `006_payment_functions.sql` | Raises unless the payer is the participant or acts for them | rewrite | `player_profiles` is now `players` / `player_details` |
| `checkout_attempts` | `start_checkout` | `006_payment_functions.sql` | Creates a checkout attempt with one line per participant and holds their seats | rewrite | Prices each participant from `tournament_entry_fees` and checks the tier's conditions; refuses a total above the one the payer was shown (`PRICE_CHANGED`). Judges a national-rated tournament on the rating of its `venue_country` (#1247) |
| `checkout_attempts` | `guard_registration_paused` | – | Trigger: refuses a new attempt while a cancellation request is pending | new | Added in #1186. Fires while `start_checkout` holds the tournament's lock |
| `checkout_attempts` | `settle_checkout_attempt` | `006_payment_functions.sql` | Settles a checkout attempt from CHIP's answer, confirming or cancelling its registrations | rewrite | Books the paid purchase as one `checkout` entry on `ledger`; on a cancelled tournament, queues each refund with its line (`refunds.payment_id`) instead of an amount. Takes CHIP's fee since #1283 |
| `checkout_attempts` | `expire_stale_pending_payments` | `006_payment_functions.sql` | Cancels pending registrations whose checkout hold has lapsed | keep | Reads `registrations` (`id`, `player_id`, `tournament_id`, `status`, `cancelled_at`, `cancellation_reason`, `current_payment_id`), `checkout_attempts` (`id`, `due_at`) and `payments` (`id`, `registration_id`, `checkout_attempt_id`), and every column it uses stays |
| `payments` | `compute_registration_amounts` | `006_payment_functions.sql` | An entry's gross, commission and organizer share | rewrite | Commission is `max(min_cents, floor(amount × rate / 100))`, and a free entry pays nothing |
| `chargebacks` | `record_chargeback` | `006_payment_functions.sql` | Records a CHIP chargeback (#916) | rewrite | Books a `chargeback` entry on `ledger` per line covered, instead of `payments` rows |
| `chargebacks` | `record_chargeback_reversal` | `006_payment_functions.sql` | Records a chargeback reversed in our favour | rewrite | Adds a `chargeback_reversal` entry on `ledger` per booked line, instead of flipping the chargeback rows to `failed` |
| `chargebacks` | `close_chargeback` | `006_payment_functions.sql` | An admin closes an open chargeback as lost | rewrite | Checks `platform.manage`, now `platform.chargeback.close`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `chargebacks` | `charged_back_registrations` | – | A tournament's registrations whose fee was charged back and hasn't come back: still confirmed, but not eligible to play; `dispute_lost` frees the seat | new | Reads `ledger` and `registrations`; service role only |
| `registrations` | `tournament_starting_list` | – | The players of a published tournament's starting rank, once registration has closed, the tournament is full, or the caller is a confirmed player or actively acts for one (#1233) | new | Added in #966, for `anon` too: `registrations` is private. Leaves out charged-back players and deleted accounts |
| `chargebacks` | `is_payment_charged_back` | – | Whether a line's money went back through a chargeback that hasn't been reversed, so no refund is queued or sent for it | new | Reads `ledger` and `chargebacks`; service role only |
| `chargebacks` | `list_chargebacks` | `006_payment_functions.sql` | Chargebacks for the admin page or a tournament | rewrite | `player_profiles` is now `players` / `player_details`; `prize_fundings` is removed; `payments` loses `created_at`; `chargeback_id` moves from `payments` to `ledger`; `chargebacks` loses `prize_funding_id`; enum value `'prize_funding'` is gone; calls `prize_pool_position`, which is dropped |
| `refunds` | `list_unfired_cancellation_refunds` | `006_payment_functions.sql` | Cancellation refunds not yet sent to CHIP (refund cron) | rewrite | `payments` loses `status`; `type` moves from `payments` to `ledger`; `refunds` loses `requested_at`. Works on `checkout_refunds` since #1258 |
| `refunds` | `refund_fire_due` | `006_payment_functions.sql` | Whether an unsettled refund may be sent to CHIP again | keep | Compares its arguments with the clock; the re-fire rule stays |
| `refunds` | `claim_refund_fire` | `006_payment_functions.sql` | Locks and stamps a refund right before it is sent to CHIP | rewrite | Reads the CHIP purchase and the amount from the refund's own line (`refunds.payment_id`), not through `registrations.current_payment_id`; already-refunded is the sum of `refund` entries on `ledger` for the purchase's lines. Works on `checkout_refunds` since #1258 |
| `refunds` | `list_stuck_refunds` | `006_payment_functions.sql` | Owed refunds due a re-fire, for the admin page | rewrite | `player_profiles` is now `players` / `player_details`; `payments` loses `user_id` and `status`; `type` moves from `payments` to `ledger`; `refunds` loses `refund_amount_cents` and `requested_at`. Works on `checkout_refunds` since #1258 |
| `refunds` | `settle_refund` | `006_payment_functions.sql` | Settles a refund from CHIP's answer | rewrite | Books a `refund` entry on `ledger` against the refund's line (`refunds.payment_id`) instead of a `payments` row. Works on `checkout_refunds` since #1258, and takes CHIP's fee since #1283 |
| `refunds` | `refund_summary_lines` | – | The refund lines whose outcome isn't final to their payer yet | new | Added in #1251; service role only |
| `refunds` | `list_due_refund_summaries` | – | The payers and tournaments with a refund email to send now (refund cron) | new | Added in #1251; service role only |
| `refunds` | `claim_refund_summary` | – | Records a payer's due refund email in `refund_notices` and returns its lines | new | Added in #1251; service role only |
| `refunds` | `record_out_of_band_refund` | `006_payment_functions.sql` | Records a refund made in the CHIP dashboard (#498) | rewrite | Queues each refund with its line (`refunds.payment_id`) and books a `refund` entry on `ledger` against it instead of a `payments` row. Works on `checkout_refunds` since #1258, and takes CHIP's fee since #1283 |
| `refunds` | `check_refund_line` | – | Constraint trigger (`trg_refunds_line`): a refund's line was paid for and charged something | new | |
| `refunds` | `refundable_cents` | – | What is left of a paid line to refund | new | Added in #1281; service role only |
| `refunds` | `check_refund_amount` | – | Trigger (`trg_refunds_amount`): fills in and caps a refund's amount | new | Added in #1281. Locks the checkout |
| `refunds` | `returned_commission` | – | The commission that goes back when more of a line does | new | Added in #1281; service role only |
| `refunds` | `refund_part_of_fee` | – | A platform admin refunds part of the fee to one player or many | new | Added in #1281; needs `platform.refund.create` |
| `refunds` | `attach_checkout_refund` | – | Trigger (`trg_refunds_attach`): puts a new refund in its checkout's refund that hasn't been sent, or opens one | new | Added in #1258. Locks the checkout, so two refunds queued at once share one |
| `tournament_reschedule_responses` | `choose_reschedule_options` | `006_payment_functions.sql` | The payer chooses, for every player of a checkout at once, to keep the place or take a refund after a reschedule | rewrite | Was `choose_reschedule_option`, one player at a time. Queues each refund with its line (`refunds.payment_id`) instead of an amount; payer only, all or nothing, and final (#1259) |
| `tournament_reschedule_responses` | `list_my_reschedule_choices` | – | The caller's paid checkouts still waiting for that choice, one row per player | new | Client-callable, for `auth.uid()` only: a payer can't read the registration of a player they no longer look after (#1259) |
| `early_payout_requests` | `early_payout_cap` | `006_payment_functions.sql` | How much may be paid early for a tournament, with the arithmetic | rewrite | Counts `pending` and `approved` `early_payout_requests` (an approved one's paid transfer at its `ledger` amount) against the ceiling |
| `early_payout_requests` | `early_payout_problem` | `006_payment_functions.sql` | Why an early payout cannot be requested or approved now, or NULL | rewrite | Slots and liveness from `early_payout_requests` and their transfers |
| `early_payout_requests` | `request_early_payout` | `006_payment_functions.sql` | An organizer requests part of the net revenue early | rewrite | Inserts an `early_payout_requests` row, not a `payouts` row; `payout.request` now covers only this action |
| `early_payout_requests` | `review_payout_request` | `006_payment_functions.sql` | An admin approves or rejects an early payout request | rewrite | Reviews an `early_payout_requests` row; approval creates its `payouts` row; checks `platform.manage`, now `platform.payout.review`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `early_payout_requests` | `close_unreviewed_early_payout_requests` | – | Closes requests not reviewed before their tournament ended (daily payout run) | new | Sets them `rejected` with a fixed note and no reviewer, so their amount goes into the automatic payout; service role only |
| `payouts` | `payout_recipient_problem` | `003_functions_triggers.sql` | Why money cannot be sent to an organization right now, or NULL | rewrite | `organizations` loses `agreement_version` and `approval_status` |
| `payouts` | `available_payout_cents` | `006_payment_functions.sql` | How much may be paid out for a tournament right now | rewrite | Reserves `pending` `early_payout_requests` along with live payouts |
| `payouts` | `tournament_payout_block_reason` | `006_payment_functions.sql` | Why no money may leave for a tournament right now, or NULL | rewrite | A refund still to be sent no longer blocks once the payment was charged back: the money is already with the payer, so that refund is never sent (`is_payment_charged_back`). The other reasons are unchanged |
| `payouts` | `tournament_payout_recipient` | – | Who a tournament's payout goes to: its accepted beneficiary, or the organizer | new | One place for the rule |
| `payouts` | `check_payout_early_request` | – | Constraint trigger (`trg_payouts_early_request`): an early payout's request is approved, and the transfer is no more than the amount requested | new | The rule spans `payouts` and `early_payout_requests` |
| `payouts` | `queue_payout` | `006_payment_functions.sql` | Creates the payout row that reserves the money before it is sent | rewrite | Queues the automatic payout (`early_payout_request_id` NULL), or the retry of a failed early payout under its request (re-running `early_payout_problem` and the cap, at most the request's amount); checks `platform.manage`, now `platform.payout.queue`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `payouts` | `claim_payout_send` | `006_payment_functions.sql` | Re-checks the blocks and marks a payout processing right before it is sent | rewrite | `payouts` loses `approval` |
| `payouts` | `settle_payout` | `006_payment_functions.sql` | Settles a payout from CHIP Send's answer | rewrite | Books a `payout` entry on `ledger` for CHIP's settled amount instead of an `organizer_payout` `payments` row and `settled_amount_cents`. Lists CHIP's fee as pending since #1283 |
| `ledger` | `record_gateway_fee` | `0196_pending_gateway_fees_functions.sql` | Books CHIP's fee for one source once, or keeps it in `pending_gateway_fees` until it is known | new | Added in #1283. Server-only |
| `payouts` | `list_organization_payout_overview` | `006_payment_functions.sql` | Each tournament's payout position for one organization | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; `payouts` loses `recipient_organization_id`, `kind` and `approval`; `request_seq` moves from `payouts` to `early_payout_requests`; enum value `'early'` is gone |
| `payouts` | `list_admin_payout_candidates` | `006_payment_functions.sql` | Tournaments an admin could pay out by hand, with what is in the way | rewrite | `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; `payouts` loses `recipient_organization_id` and `kind`; enum value `'automatic'` is gone |
| `payouts` | `payout_failures_in_a_row` | – | How many automatic payouts of a tournament have failed in a row at one bank account | new | – |
| `payouts` | `list_payable_tournaments` | `006_payment_functions.sql` | Tournaments due their automatic payout (payout cron) | rewrite | Leaves out a tournament with 3 failures in a row at the current bank account; `beneficiary_organization_id` and `beneficiary_accepted_at` move from `tournaments` to `tournament_details`; `payouts` loses `recipient_organization_id` and `approval` |
| `ledger` | `record_payout_adjustment` | `006_payment_functions.sql` | Records money an organizer paid back (#991) | rewrite | Books an `adjustment` entry on `ledger` instead of a `payments` row; checks `platform.manage`, now `platform.payout.adjust`; calls `assert_global_permission`, the new name of `assert_platform_permission` |
| `ledger` | `check_payout_booked` | – | Constraint trigger (`trg_payouts_booked`): a payout is `paid` exactly when a ledger entry points at it, checked at commit | new | Keeps `payouts` and `ledger` in step |
| `ledger` | `check_refund_booked` | – | Constraint trigger (`trg_refunds_booked`): a refund's `processed_at` is set exactly when a ledger entry for its line points at it, checked at commit | new | Keeps `refunds` and `ledger` in step |
| `winner_entry_reminders` | `claim_winner_reminders` → `claim_winner_entry_reminders` | `003_functions_triggers.sql` | Records and returns the winner-entry reminders due, once each | rewrite | Second reminder 1 day after the first (was 7), compared by venue date |
| `player_bank_accounts` (table removed) | `set_player_bank_account` | `003_functions_triggers.sql` | The only write path for a player's prize payout account | drop | Organizers pay winners directly, no prize money through the platform |
| `organization_registered_names` (table removed) | `set_organization_registered_name` | `003_functions_triggers.sql` | Records an organization's registered name | drop | `organization_registered_names` is removed |
| `account_claims` (table removed) | `create_account_claim` | `003_functions_triggers.sql` | A guardian starts handing a dependent's record over to the player (#720) | drop | `account_claims` is removed |
| `account_claims` (table removed) | `cancel_account_claim` | `003_functions_triggers.sql` | The guardian withdraws a pending handover | drop | `account_claims` is removed |
| `account_claims` (table removed) | `link_claimed_account` | `003_functions_triggers.sql` | Links the player's new login to their record when its email is confirmed | drop | `account_claims` is removed |
| `account_claims` (table removed) | `handle_claimed_user_confirmed` | `003_functions_triggers.sql` | Auth trigger: runs `link_claimed_account` when a claiming email is confirmed | drop | `account_claims` is removed |
| `prize_fundings` (table removed) | `prize_pool_position` | `006_payment_functions.sql` | Where a tournament's prize pool stands | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `available_prize_pool_cents` | `006_payment_functions.sql` | How much of a prize pool may still be awarded | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `prize_pool_blocks_registration` | `006_payment_functions.sql` | Whether an unfunded prize pool blocks registration | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `declared_prize_funders` | `006_payment_functions.sql` | Each funder's share of a prizes document | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `release_funded_tournament` | `006_payment_functions.sql` | Publishes a tournament once its prize pool is funded | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `reconcile_prize_funding_requests` | `006_payment_functions.sql` | Makes a tournament's funding requests match its prizes | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `settle_prize_funding` | `006_payment_functions.sql` | Settles a prize-funding purchase from CHIP's answer | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `claim_funding_reminder` | `006_payment_functions.sql` | Records and returns the prize-funding reminders due (#612) | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `cancel_unfunded_tournament` | `006_payment_functions.sql` | Cancels a tournament whose prize pool was never funded | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_fundings` (table removed) | `prize_funding_charged_back_cents` | `006_payment_functions.sql` | How much of a prize-funding purchase is charged back | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_funder_contacts` (table removed) | `set_prize_funder_contacts` | `006_payment_functions.sql` | Replaces a tournament's prize funder contacts | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `prize_payees` | `006_payment_functions.sql` | Whose account each winner's prize is paid to | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `enter_prize_award` | `006_payment_functions.sql` | An organizer names the winner of a platform-paid prize | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `review_prize_award` | `006_payment_functions.sql` | An admin approves or rejects a prize award | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `withdraw_prize_award` | `006_payment_functions.sql` | An organizer withdraws a prize award awaiting review | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `claim_prize_award_send` | `006_payment_functions.sql` | Marks a prize award processing right before it is sent | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `settle_prize_award` | `006_payment_functions.sql` | Settles a prize award from CHIP Send's answer | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `prize_claim_deadline` | `006_payment_functions.sql` | The last day a prize can be claimed (#668) | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_awards` (table removed) | `forfeit_expired_prize_awards` | `006_payment_functions.sql` | Forfeits prize awards unclaimed by the deadline | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `prize_returns_in_flight_cents` | `006_payment_functions.sql` | Prize-pool returns queued or sent but not settled | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `prize_pool_returnable` | `006_payment_functions.sql` | How much of a prize pool may go back to its funders, and why | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `queue_prize_pool_return` | `006_payment_functions.sql` | Queues a prize-pool return to a funder | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `list_prize_pool_return_candidates` | `006_payment_functions.sql` | Tournaments with prize-pool money to return | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `list_unfired_prize_returns` | `006_payment_functions.sql` | Prize-pool returns not yet sent to CHIP | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `claim_prize_return_fire` | `006_payment_functions.sql` | Locks a prize-pool return right before it is sent | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `book_prize_return` | `006_payment_functions.sql` | Books a settled prize-pool return on the ledger | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `settle_prize_return` | `006_payment_functions.sql` | Settles a prize-pool return from CHIP's answer | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `record_manual_prize_return` | `006_payment_functions.sql` | Records a prize-pool return made by hand | drop | Organizers pay winners directly, no prize money through the platform |
| `prize_returns` (table removed) | `list_prize_returns` | `006_payment_functions.sql` | A tournament's prize-pool returns | drop | Organizers pay winners directly, no prize money through the platform |

### Triggers

Constraint triggers (`trg_`) are listed with each table's constraints, not here, unless they replace a trigger from `003_functions_triggers.sql`.

| table | trigger | function | action | why |
| --- | --- | --- | --- | --- |
| `users` | `set_updated_at` | `update_updated_at_column` | keep | Same table; `update_updated_at_column` is kept |
| `auth.users` | `on_auth_user_created` | `handle_new_user` | keep | Same table; only `handle_new_user` is rewritten |
| `users` | `lower_email` | `lower_users_email` | keep | Same table; `lower_users_email` is kept |
| `auth.users` | `on_auth_user_signed_in` | `reactivate_account_on_sign_in` | new | Signing in cancels a pending deletion (#1051) |
| `users` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `users` | `end_guardianships_on_deletion` | `end_guardianships_on_account_deletion` | new | Fires when `deleted_at` changes (#1040) |
| `users` | `start_account_deletion` | `start_account_deletion` | new | Fires when `deleted_at` is first set (#1050) |
| `auth.users` | `on_auth_user_confirmed` | `handle_claimed_user_confirmed` | drop | `handle_claimed_user_confirmed` is dropped |
| `user_global_roles` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `fide_players` | `set_updated_at` | `update_updated_at_column` | new | New table with `updated_at` |
| `fide_ratings` | `set_updated_at` | `update_updated_at_column` | keep | Same table; `update_updated_at_column` is kept |
| `mcf_ratings` → `national_ratings` | `set_updated_at` | `update_updated_at_column` | rewrite | Goes on `national_ratings` and `national_players`, which both have `updated_at` |
| `player_profiles` → `players` / `player_details` | `set_updated_at` | `update_updated_at_column` | rewrite | Goes on `players` and `player_details`, which both have `updated_at` |
| `players` | `assign_mct_id` | `assign_mct_id` | new | Added in #1260 |
| `player_profiles` → `players` / `player_details` | `audit_trail` | `audit_trigger_func` | rewrite | Goes on `players` and `player_details` |
| `player_national_rating_ids` | `set_updated_at` | `update_updated_at_column` | new | Has `updated_at` |
| `player_national_rating_ids` | `audit_trail` | `audit_trigger_func` | new | Editable personal data |
| `player_details` | `guard_contact_email` | `guard_player_details_contact_email` | new | Notification address of a player with no login |
| `oku_verifications` | `audit_trail` | `audit_trigger_func` | new | Sensitive health data and an admin decision |
| `sensitive_data_consents` | `guard_consent_immutable` | `guard_consent_immutable` | keep | Same table; only `guard_consent_immutable` is rewritten |
| `sensitive_data_consents` | `check_on_behalf_basis` | `check_sensitive_data_consent_basis` | new | Who consented, and on what basis |
| `guardianships` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `guardianships` | `enforce_guardianship_limit` | `enforce_guardianship_limit` | keep | Same table; `enforce_guardianship_limit` is kept |
| `guardianships` | `enforce_helper_guardian_exclusive` | `enforce_helper_guardian_exclusive` | keep | Same table; only `enforce_helper_guardian_exclusive` is rewritten |
| `helper_invitations` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `account_handover` | `audit_trail` | `audit_trigger_func` | new | Moves control of a dependent's data |
| `profile_claim_requests` | `audit_trail` | `audit_trigger_func` | new | An admin decision on who owns a player profile |
| `profile_claim_requests` | `clear_profile_claim_requested_at` | `clear_profile_claim_requested_at` | new | A review ends the wait shown to the claimant (#1263) |
| `organizations` | `set_updated_at` | `update_updated_at_column` | keep | Same table; `update_updated_at_column` is kept |
| `organizations` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `organizations` | `track_partnership_end` | `track_organization_partnership_end` | drop | `track_organization_partnership_end` is dropped |
| `terms_acceptances` | `guard_append_only` | `guard_append_only` | new | Evidence of which wording a player accepted |
| `terms_acceptances` | `check_on_behalf_basis` | `check_terms_acceptance_basis` | new | Who accepted, and on what basis |
| `organizer_agreement_acceptances` | `guard_append_only` | `guard_append_only` | new | The version in force for a past payout must stay answerable |
| `organization_applications` | `audit_trail` | `audit_trigger_func` | new | Business verification; the rows are append-only, and the log records each review as it happened |
| `organization_applications` | `guard_review` | `guard_organization_application_review` | new | A submission changes only through its review |
| `organization_pricing_plans` | `audit_trail` | `audit_trigger_func` | new | Sets an organization's commission tier |
| `organization_pricing_plans` | `guard_append_only` | `guard_append_only` | new | The plan a past tournament was published under must stay answerable |
| `organization_bank_accounts` | `set_updated_at` | `update_updated_at_column` | drop | `updated_at` removed |
| `organization_bank_accounts` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `organization_documents` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `organization_memberships` → `organization_staff` | `audit_trail` | `audit_trigger_func` | rewrite | Goes on `organization_staff` |
| `organization_memberships` → `organization_staff` | `enforce_single_owner` → `trg_organization_staff_single_owner` | `check_organization_single_owner` | rewrite | Goes on `organization_staff` |
| `organization_invitations` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `commission_rates` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `tournaments` | `set_updated_at` | `update_updated_at_column` | keep | Same table; `update_updated_at_column` is kept |
| `tournaments` → `tournaments` / `tournament_details` / `tournament_entry_fees` | `audit_trail` | `audit_trigger_func` | rewrite | Stays on `tournaments` and is added on `tournament_details` and `tournament_entry_fees` |
| `tournaments` | `guard_paid_fields` | `guard_tournament_paid_fields` | keep | Same table; only `guard_tournament_paid_fields` is rewritten |
| `tournaments` | `guard_deadline_later` | `guard_tournament_deadline_later` | new | Fires only on a published tournament's earlier deadline |
| `tournaments` | `guard_seats_taken` | `guard_tournament_seats_taken` | keep | Same table; only `guard_tournament_seats_taken` is rewritten |
| `tournaments` | `guard_prizes_in_checkout` | `guard_tournament_prizes_in_checkout` | drop | No prize money through the platform |
| `tournaments` | `shift_tournament_schedule` | `shift_tournament_schedule` | keep | Same table; only `shift_tournament_schedule` is rewritten |
| `tournaments` | `shift_tournament_late_fees` | `shift_tournament_late_fees` | new | Fires when `registration_deadline` changes |
| `tournaments` | `create_details` | `create_tournament_details` | new | Every tournament has a details row |
| `tournaments` | `fix_commission_rate` | `fix_tournament_commission_rate` | keep | Same table; only `fix_tournament_commission_rate` is rewritten |
| `tournament_details` | `fix_commission_rate` | `fix_tournament_commission_rate` | new | The terms live here now; refuses a change once they're fixed |
| `tournaments` → `tournament_details` | `guard_beneficiary_columns` | `guard_tournament_beneficiary_columns` | rewrite | Moves to `tournament_details`, where its columns now are |
| `tournament_schedule_items` → `tournament_schedules` | `set_updated_at` | `update_updated_at_column` | drop | `updated_at` removed |
| `tournament_schedule_items` → `tournament_schedules` | `audit_trail` | `audit_trigger_func` | drop | A public schedule with nothing riding on its changes, so not audited |
| `tournament_winners` → `tournament_prizes` | `audit_trail` | `audit_trigger_func` | rewrite | Goes on `tournament_prizes` |
| `tournament_prizes` | `clear_winner_entered_by` | `clear_prize_winner_entered_by` | new | A deleted player's prize keeps only when the winner was entered |
| `tournament_cancellation_requests` | `set_updated_at` | `update_updated_at_column` | drop | `updated_at` removed |
| `tournament_cancellation_requests` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `tournament_reschedule_requests` | `set_updated_at` | `update_updated_at_column` | drop | `updated_at` removed |
| `tournament_reschedule_requests` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `registrations` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `registrations` | `enforce_tournament_capacity` | `check_tournament_capacity` | keep | Same table; `check_tournament_capacity` is kept |
| `registrations` | `guard_withdrawn_registration` | `guard_withdrawn_registration` | keep | Same table; `guard_withdrawn_registration` is kept |
| `checkout_attempts` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `checkout_attempts` | `guard_registration_paused` | `guard_registration_paused` | new | Before insert (#1186) |
| `payments` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `chargebacks` | `audit_trail` | `audit_trigger_func` | new | An admin closing a dispute as `lost` makes the loss final |
| `refunds` | `audit_trail` | `audit_trigger_func` | keep | Same table; only `audit_trigger_func` is rewritten |
| `refunds` | `trg_refunds_amount` | `check_refund_amount` | new | Before insert or update of the amount (#1281) |
| `refunds` | `trg_refunds_attach` | `attach_checkout_refund` | new | Before insert (#1258) |
| `checkout_refunds` | `audit_trail` | `audit_trigger_func` | new | Added in #1258 |
| `checkout_refunds` | `trg_refunds_booked` | `check_refund_booked` | new | Added in #1258 |
| `tournament_reschedule_choices` → `tournament_reschedule_responses` | `audit_trail` | `audit_trigger_func` | rewrite | Goes on `tournament_reschedule_responses` |
| `payouts` | `set_updated_at` | `update_updated_at_column` | drop | `updated_at` removed |
| `payouts` → `payouts` / `early_payout_requests` | `audit_trail` | `audit_trigger_func` | rewrite | Stays on `payouts` and is added on `early_payout_requests` |
| `ledger` | `guard_append_only` | `guard_append_only` | new | An entry is money that has already moved; a correction is a new entry |
| `player_bank_accounts` (table removed) | `set_updated_at` | `update_updated_at_column` | drop | Table removed |
| `player_bank_accounts` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |
| `organization_registered_names` (table removed) | `set_updated_at` | `update_updated_at_column` | drop | Table removed |
| `organization_registered_names` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |
| `organization_document_holds` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |
| `account_claims` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |
| `prize_fundings` (table removed) | `set_updated_at` | `update_updated_at_column` | drop | Table removed |
| `prize_fundings` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |
| `prize_funder_contacts` (table removed) | `set_updated_at` | `update_updated_at_column` | drop | Table removed |
| `prize_awards` (table removed) | `set_updated_at` | `update_updated_at_column` | drop | Table removed |
| `prize_awards` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |
| `prize_returns` (table removed) | `audit_trail` | `audit_trigger_func` | drop | Table removed |

### RLS

Row level security is enabled on every table. Tables that are kept or renamed get it again in the rewrite, the tables this schema adds get it too (marked new), and removed tables lose it with the table.

| table | action | why |
| --- | --- | --- |
| `roles` | keep | The table stays |
| `permissions` | keep | The table stays |
| `role_permissions` | keep | The table stays |
| `users` | keep | The table stays |
| `user_global_roles` | keep | The table stays |
| `fide_players` | new | New table |
| `fide_ratings` | keep | The table stays |
| `mcf_ratings` → `national_ratings` | rewrite | Enabled on `national_ratings` and `national_players` |
| `player_profiles` → `players` / `player_details` | rewrite | Enabled on `players` and `player_details` |
| `mct_id_counters` | new | Added in #1260. No policy: only the server reads it |
| `player_national_rating_ids` | new | New table |
| `terms_acceptances` | new | New table |
| `oku_verifications` | new | New table |
| `sensitive_data_consents` | keep | The table stays |
| `guardianships` | keep | The table stays |
| `guardianship_age_out_notices` | keep | The table stays |
| `helper_invitations` | keep | The table stays |
| `account_handover` | new | New table |
| `profile_claim_requests` | new | New table |
| `organizations` | keep | The table stays |
| `audit_logs` | keep | The table stays |
| `organizer_agreement_acceptances` | new | New table |
| `organization_application_events` → `organization_applications` | rewrite | Enabled on `organization_applications` |
| `organization_pricing_plans` | new | New table |
| `organization_bank_accounts` | keep | The table stays |
| `organization_documents` | keep | The table stays |
| `organization_memberships` → `organization_staff` | rewrite | Enabled on `organization_staff` |
| `organization_invitations` | keep | The table stays |
| `commission_rates` | keep | The table stays |
| `tournaments` → `tournaments` / `tournament_details` / `tournament_entry_fees` | keep | The table stays; `tournament_details` and `tournament_entry_fees` are new tables and get it too |
| `tournament_schedule_items` → `tournament_schedules` | rewrite | Enabled on `tournament_schedules` |
| `tournament_prize_categories` | new | New table |
| `tournament_winners` → `tournament_prizes` | rewrite | Enabled on `tournament_prizes` |
| `tournament_cancellation_requests` | keep | The table stays |
| `tournament_reschedule_requests` | keep | The table stays |
| `registrations` | keep | The table stays |
| `checkout_attempts` | keep | The table stays |
| `payments` | keep | The table stays |
| `chargebacks` | keep | The table stays |
| `refunds` | keep | The table stays |
| `checkout_refunds` | new | Added in #1258 |
| `pending_gateway_fees` | new | Added in #1283 |
| `tournament_reschedule_choices` → `tournament_reschedule_responses` | rewrite | Enabled on `tournament_reschedule_responses` |
| `send_budget_requests` | new | New table |
| `payouts` → `payouts` / `early_payout_requests` | keep | The table stays; `early_payout_requests` is a new table and gets it too |
| `ledger` | new | New table |
| `winner_reminders` → `winner_entry_reminders` | rewrite | Enabled on `winner_entry_reminders` |
| `bug_reports` | keep | The table stays |
| `player_bank_accounts` (table removed) | drop | Table removed |
| `organization_registered_names` (table removed) | drop | Table removed |
| `organization_document_holds` (table removed) | drop | Table removed |
| `account_claims` (table removed) | drop | Table removed |
| `prize_fundings` (table removed) | drop | Table removed |
| `prize_funder_contacts` (table removed) | drop | Table removed |
| `prize_awards` (table removed) | drop | Table removed |
| `prize_returns` (table removed) | drop | Table removed |

### Policies

Every policy once the rewrite is done, by table in table order, with what happens to today's policy. Dropped policies sit with their table, and those of removed tables come last. A table with no row here has RLS and no policies, so only the server reads it. Clients only read: the storage uploads and deletes are the only client writes. A role is an app role from the [permission matrices](#accounts-and-roles), with the key the policy checks; *anyone* includes signed-out visitors. The actions are the ones in [Migrating to this schema](#migrating-to-this-schema).

| table | visibility | policy | operation granted | role | action | why |
| --- | --- | --- | --- | --- | --- | --- |
| `roles` | public | Signed-in users can read roles | SELECT | any signed-in user | rename | Was "Anyone can read roles". Same table and rule. It is granted only to `authenticated`, so the name says signed-in users, not anyone |
| `permissions` | public | Signed-in users can read permissions | SELECT | any signed-in user | rename | Was "Anyone can read permissions". Same table and rule. It is granted only to `authenticated`, so the name says signed-in users, not anyone |
| `role_permissions` | public | Signed-in users can read role_permissions | SELECT | any signed-in user | rename | Was "Anyone can read role_permissions". Same table and rule. It is granted only to `authenticated`, so the name says signed-in users, not anyone |
| `users` | private | Users can view own profile | SELECT | the account holder, unless the account is soft-deleted | rewrite | Calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())`. Now needs `deleted_at IS NULL`: only platform admins see soft-deleted accounts |
| `users` | private | Platform admins can view all users | SELECT | `platform_admin` (`platform.user.read`) | rewrite | Checks `platform.manage`, now `platform.user.read` |
| `user_global_roles` | private | Users can view own global roles | SELECT | the account holder | rewrite | Same rule, but calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `user_global_roles` | private | Platform admins can view global roles | SELECT | `platform_admin` (`platform.role.read`) | rewrite | Checks `platform.manage`, now `platform.role.read` |
| `fide_players` | public | Anyone can view FIDE players | SELECT | anyone | new | Public data from FIDE, read like `fide_ratings` |
| `fide_ratings` | public | Anyone can view FIDE ratings | SELECT | anyone | keep | Same table and rule |
| `national_players` | public | Anyone can view national players | SELECT | anyone | new | Public data from the federations, read like `national_ratings` |
| `national_ratings` | public | Anyone can view national ratings | SELECT | anyone | rewrite | `mcf_ratings` is now `national_ratings` / `national_players` |
| `players` | public | Public can view players | SELECT | anyone, unless the player's account is soft-deleted (`player_account_is_deleted`) | new | `players` holds only what a public profile shows; public pages read it with the session client. A player with no account (a dependent) is always visible |
| `players` | public | Platform admins can view players | SELECT | `platform_admin` (`platform.user.read`) | new | Includes players of soft-deleted accounts |
| `player_national_rating_ids` | public | Viewers of a player can view their national rating ids | SELECT | anyone who can see the player | new | Part of the public profile |
| `player_details` | private | Players can view own profile | SELECT | the player, guardian or helper (`can_act_for`) | rewrite | `player_profiles` is now `players` / `player_details`; `players` is public, so this covers `player_details`: the player and whoever acts for them (`can_act_for`) |
| `player_details` | private | Platform admins can view player profiles | SELECT | `platform_admin` (`platform.user.read`) | rewrite | `players` is public, so this covers `player_details`; checks `platform.manage`, now `platform.user.read` |
| `player_profiles` → `players` / `player_details` | — | Org members can view player profiles | — | — | drop | It let any organization's staff read every profile. `players` is public, and `player_details` has no organizer policy: organizers get a registrant's date of birth through the roster function |
| `storage.objects` (`avatars`) | public | Avatars are publicly readable | SELECT | anyone | keep | Same table and rule |
| `storage.objects` (`avatars`) | private | Users can manage own avatar | INSERT | the player, guardian or helper (`can_act_for`), in the player's folder | rewrite | Avatars move to `players`, so the folder is `players/<player id>` (checked with `can_act_for`), not `users/<user id>` compared with `app_user_id`, which is dropped |
| `storage.objects` (`avatars`) | private | Users can delete own avatar | DELETE | the player, guardian or helper (`can_act_for`), in the player's folder | rewrite | Avatars move to `players`, so the folder is `players/<player id>` (checked with `can_act_for`), not `users/<user id>` compared with `app_user_id`, which is dropped |
| `terms_acceptances` | private | Players and those acting for them can view their Terms acceptances | SELECT | the account holder who accepted; the player, guardian or helper (`can_act_for`) | new | The account holder who accepted (`accepted_by = (select auth.uid())`) and whoever acts for the player (`can_act_for(on_behalf)`). No key reads it |
| `oku_verifications` | private | Players and those acting for them can view their OKU verification | SELECT | the player, guardian or helper (`can_act_for`) | new | `can_act_for(player_id)` |
| `oku_verifications` | private | Platform admins can view OKU verifications | SELECT | `platform_admin` (`platform.oku.read`) | new | Checks `platform.oku.read` |
| `storage.objects` (`oku-documents`) | private | Players and those acting for them can upload an OKU document | INSERT | the player, guardian or helper (`can_act_for`) | keep | Same table and rule |
| `storage.objects` (`oku-documents`) | private | OKU documents readable by those acting for the player or admin | SELECT | the player, guardian or helper (`can_act_for`); `platform_admin` (`platform.oku.read`) | rewrite | Checks `platform.manage`, now `platform.oku.read` |
| `sensitive_data_consents` | private | Users can view own sensitive data consents | SELECT | the player, guardian or helper (`can_act_for`) | keep | Same table and rule |
| `sensitive_data_consents` | private | Platform admins can view sensitive data consents | SELECT | `platform_admin` (`platform.oku.read`) | rewrite | Checks `platform.manage`, now `platform.oku.read` |
| `guardianships` | private | Guardian and dependent can view their guardianship | SELECT | the guardian or helper (`guardian_user_id`); the dependent, once they have an account | rewrite | Same rule, but calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `helper_invitations` | private | Players can view their own helper invitations | SELECT | the player who invited (`player_user_id`) | rewrite | Same rule, but calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `profile_claim_requests` | private | Platform admins can view profile claim requests | SELECT | `platform_admin` (`platform.profile_claim.read`) | new | Checks `platform.profile_claim.read` |
| `organizations` | public | Public can view approved organizations | SELECT | anyone | rewrite | `organizations` loses `approval_status`. Now needs `deleted_at IS NULL` too: only platform admins see soft-deleted organizations |
| `organizations` | private | Applicants can view own organization | SELECT | the account holder who applied (`created_by`) | new | An organization under review has no staff yet, and the public can't see it. Needs `deleted_at IS NULL` |
| `organizations` | private | Staff can view own org | SELECT | `owner`, `admin` (`is_org_member`) | rewrite | Was "Members can view own org". There is no `member` role, so the name says staff. Now needs `deleted_at IS NULL`: only platform admins see soft-deleted organizations |
| `organizations` | private | Platform admins can view organizations | SELECT | `platform_admin` (`platform.organization.read`) | rewrite | Checks `platform.manage`, now `platform.organization.read` |
| `storage.objects` (`avatars`) | private | Org managers can manage org avatar | INSERT | `owner` (`org.update`) | rewrite | Checks `org.manage`, now `org.update` |
| `storage.objects` (`avatars`) | private | Org managers can delete org avatar | DELETE | `owner` (`org.update`) | rewrite | Checks `org.manage`, now `org.update` |
| `audit_logs` | private | Platform admins can view all audit logs | SELECT | `platform_admin` (`platform.audit_log.read`) | rewrite | Checks `platform.manage`, now `platform.audit_log.read` |
| `audit_logs` | private | Org admins can view org-scoped audit logs | SELECT | `owner` (`org.audit_log.read`) | rewrite | Checks `org.manage`, now `org.audit_log.read` |
| `audit_logs` | private | Users can view own account audit logs | SELECT | the account holder, for their own account and player rows | rewrite | `player_profiles` is now `players` / `player_details`; calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `organizer_agreement_acceptances` | private | Platform admins can view organizer agreement acceptances | SELECT | `platform_admin` (`platform.org_application.read`) | new | Checks `platform.org_application.read`: the agreement is first accepted in the application |
| `organizer_agreement_acceptances` | private | Staff can view own agreement acceptances | SELECT | `owner`, `admin` (`is_org_member`) | new | Added in #966: the dashboard asks for a new acceptance when the agreement changes |
| `organization_applications` | private | Applicants can view own applications | SELECT | the account holder who submitted it (`submitted_by`) | new | `submitted_by = (select auth.uid())`, so an applicant sees each of their submissions and its review |
| `organization_applications` | private | Platform admins can view organization applications | SELECT | `platform_admin` (`platform.org_application.read`) | new | Checks `platform.org_application.read` |
| `organization_applications` | private | Org managers can view own applications | SELECT | `owner` (`org.update`) | new | Added in #966: the settings page shows what was verified, also to an owner who didn't submit it |
| `organization_pricing_plans` | private | Org staff can view their pricing plans | SELECT | `owner`, `admin` (`pricing_plan.read`) | new | Checks `pricing_plan.read` in the organization |
| `organization_pricing_plans` | private | Platform admins can view pricing plans | SELECT | `platform_admin` (`platform.org_pricing_plan.read`) | new | Checks `platform.org_pricing_plan.read` |
| `organization_bank_accounts` | private | Org bank managers can view own bank accounts | SELECT | `owner` (`bank_account.read`) | rewrite | Checks `bank_account.manage`, now `bank_account.read` |
| `organization_bank_accounts` | private | Platform admins can view bank accounts | SELECT | `platform_admin` (`platform.bank_account.read`) | rewrite | Checks `platform.manage`, now `platform.bank_account.read` |
| `organization_documents` | private | Org managers can view own documents | SELECT | `owner` (`org.document.read`) | rewrite | Checks `org.manage`, now `org.document.read` |
| `organization_documents` | private | Uploaders can view own org documents | SELECT | the account holder who uploaded it (`uploaded_by`) | new | An applicant amending an application isn't staff yet. Matches the storage policy, which lets the uploader open the file |
| `organization_documents` | private | Platform admins can view org documents | SELECT | `platform_admin` (`platform.org_application.read`) | rewrite | Checks `platform.manage`, now `platform.org_application.read` |
| `storage.objects` (`organization-documents`) | private | Users can upload own org document | INSERT | the account holder, in their own folder | rewrite | Same rule, but calls `app_user_id`, which is dropped, so it compares the folder with `(select auth.uid())::text` |
| `storage.objects` (`organization-documents`) | private | Org documents readable by uploader or admin | SELECT | the uploader; `platform_admin` (`platform.org_application.read`) | rewrite | Checks `platform.manage`, now `platform.org_application.read`; calls `app_user_id`, which is dropped, so it compares the folder with `(select auth.uid())::text` |
| `organization_staff` | private | Staff can view org staff | SELECT | `owner`, `admin` (`is_org_member`) | rewrite | Was "Members can view org memberships". `organization_memberships` is now `organization_staff`, and there is no `member` role, so the name says staff |
| `organization_staff` | private | Platform admins can view memberships | SELECT | `platform_admin` (`platform.organization.read`) | rewrite | `organization_memberships` is now `organization_staff`; checks `platform.manage`, now `platform.organization.read` |
| `organization_invitations` | private | Invitees can view their pending invitations | SELECT | the account holder whose mailbox (`canonical_email`) it was sent to | new | Added in #966. SELECT is granted per column, without `token_hash`; an organization's own list is read by the server |
| `commission_rates` | private | Platform admins can view the commission schedule | SELECT | `platform_admin` (`platform.commission.read`) | rewrite | Checks `platform.manage`, now `platform.commission.read` |
| `tournaments` | public | Public can view published tournaments | SELECT | anyone, once published | rewrite | Also needed on `tournament_entry_fees` |
| `tournaments` | private | Org members can view own tournaments | SELECT | `owner`, `admin` (`tournament.read`) | rewrite | Checks `tournament.view`, now `tournament.read`; also needed on `tournament_details` and `tournament_entry_fees` |
| `tournaments` | private | Platform admins can view tournaments | SELECT | `platform_admin` (`platform.tournament.read`) | rewrite | Checks `platform.manage`, now `platform.tournament.read`; also needed on `tournament_details` and `tournament_entry_fees` |
| `tournaments` | private | Participants can view their cancelled tournaments | SELECT | a player with a registration in it, their guardian or helper (`participates_in_tournament`) | new | Added in #966: only a `published` tournament is public, and a player still sees what they paid for |
| `tournament_details` | private | Org members can view own tournaments | SELECT | `owner`, `admin` (`tournament.read`) | rewrite | Checks `tournament.view`, now `tournament.read`; also needed on `tournament_details` and `tournament_entry_fees` |
| `tournament_details` | private | Platform admins can view tournaments | SELECT | `platform_admin` (`platform.tournament.read`) | rewrite | Checks `platform.manage`, now `platform.tournament.read`; also needed on `tournament_details` and `tournament_entry_fees` |
| `tournament_details` | private | Nominated beneficiaries can view tournament details | SELECT | `owner` of the nominated organization (`payout.beneficiary.respond`) | new | The nominee answers the nomination knowing the commission terms; a withdrawn or declined nomination ends it |
| `tournament_entry_fees` | public | Public can view published tournaments | SELECT | anyone, once published | rewrite | Also needed on `tournament_entry_fees` |
| `tournament_entry_fees` | private | Org members can view own tournaments | SELECT | `owner`, `admin` (`tournament.read`) | rewrite | Checks `tournament.view`, now `tournament.read`; also needed on `tournament_details` and `tournament_entry_fees` |
| `tournament_entry_fees` | private | Platform admins can view tournaments | SELECT | `platform_admin` (`platform.tournament.read`) | rewrite | Checks `platform.manage`, now `platform.tournament.read`; also needed on `tournament_details` and `tournament_entry_fees` |
| `tournament_entry_fees` | private | Participants can view their cancelled tournaments | SELECT | a player with a registration in it, their guardian or helper (`participates_in_tournament`) | new | Added in #966: only a `published` tournament is public, and a player still sees what they paid for |
| `tournament_schedules` | public | Schedule items are visible with their tournament | SELECT | whoever can see the tournament: anyone once it is published; `owner`, `admin` (`tournament.read`) and `platform_admin` (`platform.tournament.read`) before | rewrite | `tournament_schedule_items` is now `tournament_schedules` |
| `tournament_prize_categories` | public | Prize categories are visible with their tournament | SELECT | whoever can see the tournament: anyone once it is published; `owner`, `admin` (`tournament.read`) and `platform_admin` (`platform.tournament.read`) before | new | Like `tournament_schedules`: a category is visible to whoever can see its tournament, so the tournament's policies decide |
| `tournament_prizes` | public | Prizes are visible with their tournament | SELECT | whoever can see the tournament: anyone once it is published; `owner`, `admin` (`tournament.read`) and `platform_admin` (`platform.tournament.read`) before | new | Like `tournament_schedules`: a prize is visible to whoever can see its tournament. The winner columns aren't granted to clients (#1180): the public winners come from `public_tournament_winners` |
| `tournament_winners` → `tournament_prizes` | — | Org members can view their tournaments' winners | — | — | drop | Winners are public with the prize |
| `tournament_winners` → `tournament_prizes` | — | Winners can view their own results | — | — | drop | Winners are public with the prize |
| `tournament_winners` → `tournament_prizes` | — | Platform admins can view tournament winners | — | — | drop | Winners are public with the prize |
| `tournament_cancellation_requests` | private | Org members can view own cancellation requests | SELECT | `owner`, `admin` (`tournament.read`) | rewrite | Checks `tournament.view`, now `tournament.read` |
| `tournament_cancellation_requests` | private | Platform admins can view cancellation requests | SELECT | `platform_admin` (`platform.tournament_cancellation.read`) | rewrite | Checks `platform.manage`, now `platform.tournament_cancellation.read` |
| `tournament_reschedule_requests` | private | Org members can view own reschedule requests | SELECT | `owner`, `admin` (`tournament.read`) | rewrite | Checks `tournament.view`, now `tournament.read` |
| `tournament_reschedule_requests` | private | Platform admins can view reschedule requests | SELECT | `platform_admin` (`platform.tournament_reschedule.read`) | rewrite | Checks `platform.manage`, now `platform.tournament_reschedule.read` |
| `registrations` | private | Players can view own registrations | SELECT | the player, guardian or helper (`can_act_for`) | keep | Same table and rule |
| `registrations` | private | Org members can view tournament registrations | SELECT | `owner`, `admin` (`registration.read`) | rewrite | Checks `registration.view`, now `registration.read` |
| `registrations` | private | Platform admins can view registrations | SELECT | `platform_admin` (`platform.tournament.read`) | rewrite | Checks `platform.manage`, now `platform.tournament.read` |
| `checkout_attempts` | private | Payers can view own checkout attempts | SELECT | the payer (`payer_user_id`), and whoever acts for the payer's player | rewrite | `player_profiles` is now `players` / `player_details`; calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `checkout_attempts` | private | Org members can view tournament checkout attempts | SELECT | `owner`, `admin` (`payment.read`) | rewrite | Checks `payment.view`, now `payment.read` |
| `checkout_attempts` | private | Platform admins can view checkout attempts | SELECT | `platform_admin` (`platform.payment.read`) | rewrite | Checks `platform.manage`, now `platform.payment.read` |
| `payments` | private | Players can view own payments | SELECT | the payer of its checkout attempt; the player, guardian or helper (`can_act_for`) | rewrite | `player_profiles` is now `players` / `player_details`; `payments` loses `user_id`; calls `app_user_id`, which is dropped, so it compares with `(select auth.uid())` |
| `payments` | private | Org members can view tournament payments | SELECT | `owner`, `admin` (`payment.read`) | rewrite | Checks `payment.view`, now `payment.read` |
| `payments` | private | Platform admins can view payments | SELECT | `platform_admin` (`platform.payment.read`) | rewrite | Checks `platform.manage`, now `platform.payment.read` |
| `chargebacks` | private | Org members can view tournament chargebacks | SELECT | `owner`, `admin` (`chargeback.read`) | new | Checks `chargeback.read` in the tournament's organization |
| `chargebacks` | private | Platform admins can view chargebacks | SELECT | `platform_admin` (`platform.chargeback.read`) | new | Checks `platform.chargeback.read` |
| `refunds` | private | Players can view refunds of own registrations | SELECT | the player, guardian or helper (`can_act_for`) | keep | Same table and rule |
| `refunds` | private | Org refund managers can view tournament refunds | SELECT | `owner`, `admin` (`refund.read`) | rewrite | Checks `refund.manage`, now `refund.read` |
| `refunds` | private | Platform admins can view refunds | SELECT | `platform_admin` (`platform.refund.read`) | rewrite | Checks `platform.manage`, now `platform.refund.read` |
| `checkout_refunds` | private | Viewers of a refund can view its checkout refund | SELECT | whoever can read one of its `refunds` | new | Added in #1258 |
| `pending_gateway_fees` | private | Platform admins can view the fees not known yet | SELECT | `platform_admin` (`platform.payment.read`) | new | Added in #1283 |
| `tournament_reschedule_responses` | private | Players can view reschedule choices of own registrations | SELECT | the player, guardian or helper (`can_act_for`) | rewrite | `tournament_reschedule_choices` is now `tournament_reschedule_responses` |
| `tournament_reschedule_responses` | private | Platform admins can view reschedule choices | SELECT | `platform_admin` (`platform.tournament_reschedule.read`) | rewrite | `tournament_reschedule_choices` is now `tournament_reschedule_responses`; checks `platform.manage`, now `platform.tournament_reschedule.read` |
| `tournament_reschedule_responses` | private | Org members can view reschedule choices | SELECT | `owner`, `admin` (`registration.read`) | new | Added in #966: the manage page counts the answers |
| `early_payout_requests` | private | Org payout viewers can view payouts | SELECT | `owner`, `admin` (`payout.read`) of the organizing organization | rewrite | The organizing organization is the tournament's `organization_id` (`payouts.organization_id` dropped); the recipient's viewers still see it through `recipient_org_id`; checks `payout.view`, now `payout.read`; also needed on `early_payout_requests` |
| `early_payout_requests` | private | Platform admins can view payouts | SELECT | `platform_admin` (`platform.payout.read`) | rewrite | Checks `platform.manage`, now `platform.payout.read`; also needed on `early_payout_requests` |
| `send_budget_requests` | private | Platform admins can view send budget requests | SELECT | `platform_admin` (`platform.payout.read`) | new | Checks `platform.payout.read`: the payout queue shows payouts awaiting budget |
| `payouts` | private | Org payout viewers can view payouts | SELECT | `owner`, `admin` (`payout.read`) of the organizing or the recipient organization | rewrite | The organizing organization is the tournament's `organization_id` (`payouts.organization_id` dropped); the recipient's viewers still see it through `recipient_org_id`; checks `payout.view`, now `payout.read`; also needed on `early_payout_requests` |
| `payouts` | private | Platform admins can view payouts | SELECT | `platform_admin` (`platform.payout.read`) | rewrite | Checks `platform.manage`, now `platform.payout.read`; also needed on `early_payout_requests` |
| `ledger` | private | Org members can view their tournaments' ledger entries | SELECT | `owner`, `admin` (`payment.read`), except `gateway_fee` entries | new | Checks `payment.read` in `organization_id`, the organizing organization. Leaves out `gateway_fee` entries, which are the platform's cost |
| `ledger` | private | Platform admins can view the ledger | SELECT | `platform_admin` (`platform.payment.read`) | new | Checks `platform.payment.read` |
| `bug_reports` | private | Platform admins can view bug reports | SELECT | `platform_admin` (`platform.bug_report.read`) | rewrite | Checks `platform.manage`, now `platform.bug_report.read` |
| `player_bank_accounts` (table removed) | — | Players can view own bank accounts | — | — | drop | Table removed |
| `player_bank_accounts` (table removed) | — | Platform admins can view player bank accounts | — | — | drop | Table removed |
| `prize_fundings` (table removed) | — | Org payout viewers can view prize fundings | — | — | drop | Table removed |
| `prize_fundings` (table removed) | — | Platform admins can view prize fundings | — | — | drop | Table removed |
| `prize_funder_contacts` (table removed) | — | Org members can view prize funder contacts | — | — | drop | Table removed |
| `prize_funder_contacts` (table removed) | — | Platform admins can view prize funder contacts | — | — | drop | Table removed |
| `prize_awards` (table removed) | — | Org payout viewers can view prize awards | — | — | drop | Table removed |
| `prize_awards` (table removed) | — | Winners can view own prize awards | — | — | drop | Table removed |
| `prize_awards` (table removed) | — | Platform admins can view prize awards | — | — | drop | Table removed |
| `prize_returns` (table removed) | — | Org payout viewers can view prize returns | — | — | drop | Table removed |
| `prize_returns` (table removed) | — | Platform admins can view prize returns | — | — | drop | Table removed |

### Views

| table | view | action | why |
| --- | --- | --- | --- |
| `fide_ratings` | `current_fide_ratings` | rewrite | `fide_ratings.fide_id` is now `id` |
| `national_ratings` | `current_mcf_ratings` | rewrite as `current_national_ratings` | `mcf_ratings` is now `national_ratings`: the latest month per `(country, id)` |
| `registrations` | `active_registrations` | new | Confirmed registrations in tournaments that aren't cancelled, so no reader forgets the tournament's status |
| `ledger` | `tournament_payout_summary` | rewrite | Computed from `ledger` and `payments` instead of `payments` rows by `type` and `status`; the prize totals go |
