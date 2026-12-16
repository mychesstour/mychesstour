# Database schema

Every table in the `public` schema, as migrations 001–007 (`supabase/migrations/`) create it. Read from staging's catalog after the v0.18.6-beta migration, with each column's purpose taken from the comments in `001_tables.sql`.

- **Required / optional** is the column's `NOT NULL`. A column a draft leaves empty is optional here even when publishing needs it; the table's CHECK constraints say when.
- **Constraints** are the ones Postgres enforces on the table: primary and foreign keys, unique constraints and unique indexes, CHECKs, and constraint triggers. Rules enforced by ordinary triggers and functions (`003_functions_triggers.sql`, `006_payment_functions.sql`) and by RLS (`004_rls.sql`) aren't listed.
- Enum types are listed [at the end](#enum-types). Views are under [Views](#views).
- The schema changes through migrations ([database-migrations.md](database-migrations.md)). Update this page in the PR that changes a table.

## Contents

- **Accounts and roles:** [roles](#roles), [permissions](#permissions), [role_permissions](#role_permissions), [users](#users), [user_global_roles](#user_global_roles)
- **Players:** [player_profiles](#player_profiles), [fide_ratings](#fide_ratings), [mcf_ratings](#mcf_ratings), [guardianships](#guardianships), [guardianship_age_out_notices](#guardianship_age_out_notices), [account_claims](#account_claims), [helper_invitations](#helper_invitations), [player_bank_accounts](#player_bank_accounts), [sensitive_data_consents](#sensitive_data_consents)
- **Organizations:** [organizations](#organizations), [organization_application_events](#organization_application_events), [organization_registered_names](#organization_registered_names), [organization_bank_accounts](#organization_bank_accounts), [organization_documents](#organization_documents), [organization_document_holds](#organization_document_holds), [organization_memberships](#organization_memberships), [organization_invitations](#organization_invitations)
- **Tournaments:** [commission_rates](#commission_rates), [tournaments](#tournaments), [tournament_schedule_items](#tournament_schedule_items), [tournament_cancellation_requests](#tournament_cancellation_requests), [tournament_reschedule_requests](#tournament_reschedule_requests), [tournament_reschedule_choices](#tournament_reschedule_choices), [registrations](#registrations)
- **Money:** [checkout_attempts](#checkout_attempts), [payments](#payments), [refunds](#refunds), [payouts](#payouts), [chargebacks](#chargebacks)
- **Prizes:** [prize_funder_contacts](#prize_funder_contacts), [prize_fundings](#prize_fundings), [prize_awards](#prize_awards), [prize_returns](#prize_returns), [tournament_winners](#tournament_winners), [winner_reminders](#winner_reminders)
- **Operations:** [audit_logs](#audit_logs), [bug_reports](#bug_reports)

## Accounts and roles

### roles

Data-driven roles (platform admin, organization owner, …). Scope says whether a role is platform-wide or per organization.

| column  | data_type     | required / optional  | usage / purpose                                                                    |
| ------- | ------------- | -------------------- | ---------------------------------------------------------------------------------- |
| `id`    | `smallint`    | generated (identity) | Role id (server-only identity).                                                    |
| `name`  | `varchar(50)` | required             | Role key: `platform_admin` (global), or `owner`, `admin`, `member` (organization). |
| `scope` | `role_scope`  | required             | `global` (platform-wide) or `organization` (per organization).                     |

Constraints on `roles`:

- Primary key: `(id)`
- Unique `(name)` (`roles_name_key`)
- Unique `(id, scope)` (`uq_roles_id_scope`)

### permissions

Permission keys that roles grant (e.g. `bank_account.manage`, `platform.manage`).

| column | data_type     | required / optional  | usage / purpose                              |
| ------ | ------------- | -------------------- | -------------------------------------------- |
| `id`   | `smallint`    | generated (identity) | Permission id (server-only identity).        |
| `key`  | `varchar(50)` | required             | Permission key checked by RLS and functions. |

Constraints on `permissions`:

- Primary key: `(id)`
- Unique `(key)` (`permissions_key_key`)

### role_permissions

Which permissions each role grants.

| column          | data_type  | required / optional | usage / purpose           |
| --------------- | ---------- | ------------------- | ------------------------- |
| `role_id`       | `smallint` | required            | The role.                 |
| `permission_id` | `smallint` | required            | The permission it grants. |

Constraints on `role_permissions`:

- Primary key: `(role_id, permission_id)`
- Foreign key `permission_id` → `permissions(id)`, on delete cascade
- Foreign key `role_id` → `roles(id)`, on delete cascade

### users

An account on the platform (#1000). The password lives in Supabase Auth; a person who plays is a `player_profiles` row.

| column              | data_type      | required / optional       | usage / purpose                                                                                           |
| ------------------- | -------------- | ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `id`                | `uuid`         | required                  | The Supabase Auth user id (`auth.users.id`); deleting the auth user deletes the row.                      |
| `email`             | `varchar(255)` | required                  | Sign-in and mail address, stored lower-cased.                                                             |
| `avatar_path`       | `varchar(255)` | optional                  | Object path of the avatar in the `avatars` bucket, inside the user's own folder; responses build the URL. |
| `verified_at`       | `timestamptz`  | optional                  | When the email address was confirmed.                                                                     |
| `terms_version`     | `varchar(20)`  | optional                  | Which Terms of Service version the user accepted (written server-side, never from the request).           |
| `terms_accepted_at` | `timestamptz`  | optional                  | When those Terms were accepted.                                                                           |
| `created_at`        | `timestamptz`  | required, default `now()` | When the account was created.                                                                             |
| `updated_at`        | `timestamptz`  | required, default `now()` | Last update.                                                                                              |
| `deleted_at`        | `timestamptz`  | optional                  | Soft-delete time of the account.                                                                          |
| `locale`            | `app_locale`   | required, default `'en'`  | Language the person reads the site in; emails go out in it.                                               |
| `email_canonical`   | `varchar(255)` | generated                 | The mailbox the address reaches (lower-cased, `+tag` and Gmail dots dropped); unique among active users.  |

Constraints on `users`:

- Primary key: `(id)`
- Foreign key `id` → `auth.users(id)`, on delete cascade
- Unique `(email)` where `deleted_at IS NULL` (index `idx_users_email_active`)
- Unique `(email_canonical)` where `deleted_at IS NULL` (index `idx_users_email_canonical_active`)
- `chk_terms_shape`: `(terms_version IS NULL) = (terms_accepted_at IS NULL)`
- `chk_users_avatar_path_own_folder`: `(avatar_path IS NULL) OR (avatar_path ~ (('^users/' || id) || '/[^/]+$'))`
- `chk_users_email_lower`: `email = lower(email)`

### user_global_roles

Platform-wide roles held by a user (e.g. platform admin).

| column    | data_type  | required / optional | usage / purpose       |
| --------- | ---------- | ------------------- | --------------------- |
| `user_id` | `uuid`     | required            | The user.             |
| `role_id` | `smallint` | required            | The global role held. |

Constraints on `user_global_roles`:

- Primary key: `(user_id, role_id)`
- Foreign key `role_id` → `roles(id)`, on delete restrict
- Foreign key `user_id` → `users(id)`, on delete cascade

## Players

### player_profiles

A person who plays (#1000): an account holder's player record, or a dependent with no account.

| column                  | data_type      | required / optional                   | usage / purpose                                                                                              |
| ----------------------- | -------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `id`                    | `uuid`         | required, default `gen_random_uuid()` | Player id, always its own random uuid (never a users id).                                                    |
| `user_id`               | `uuid`         | optional                              | The account this player signs in with; NULL for a dependent.                                                 |
| `first_name`            | `varchar(255)` | required                              | Given name(s).                                                                                               |
| `last_name`             | `varchar(255)` | required                              | Family name.                                                                                                 |
| `contact_email`         | `varchar(255)` | optional                              | Notification address for a dependent with no login; never a sign-in identity.                                |
| `date_of_birth`         | `date`         | optional                              | Date of birth, for age categories and eligibility.                                                           |
| `gender`                | `gender`       | optional                              | Gender, for gender-restricted categories.                                                                    |
| `nationality`           | `char(2)`      | optional                              | ISO 3166-1 alpha-2 country code, upper case.                                                                 |
| `fide_id`               | `integer`      | optional                              | The player's FIDE id (ratings in `fide_ratings`).                                                            |
| `fide_rating_synced_at` | `timestamptz`  | optional                              | When the FIDE sync last ran for this player.                                                                 |
| `fide_name_verified`    | `boolean`      | optional                              | Whether the stored name matched the FIDE profile; NULL = not checked yet. FIDE ratings count only when true. |
| `fide_verified_name`    | `text`         | optional                              | The name on the FIDE profile, as checked.                                                                    |
| `mcf_id`                | `integer`      | optional                              | The player's MCF (national federation) id.                                                                   |
| `oku_status`            | `oku_status`   | required, default `'none'`            | OKU (disability) verification state; `verified` unlocks OKU fee tiers.                                       |
| `oku_document_path`     | `text`         | optional                              | Path of the uploaded OKU card in the private `oku-documents` bucket.                                         |
| `oku_reviewed_by`       | `uuid`         | optional                              | Admin who reviewed the OKU card.                                                                             |
| `oku_reviewed_at`       | `timestamptz`  | optional                              | When the OKU card was reviewed.                                                                              |
| `oku_rejection_reason`  | `text`         | optional                              | Why the OKU card was rejected.                                                                               |
| `created_at`            | `timestamptz`  | required, default `now()`             | When the profile was created.                                                                                |
| `updated_at`            | `timestamptz`  | required, default `now()`             | Last update.                                                                                                 |

Constraints on `player_profiles`:

- Primary key: `(id)`
- Foreign key `oku_reviewed_by` → `users(id)`, on delete set null
- Foreign key `user_id` → `users(id)`, on delete cascade
- Unique `(user_id)` (`player_profiles_user_id_key`)
- Unique `(fide_id)` where `fide_id IS NOT NULL` (index `player_profiles_fide_id_key`)
- Unique `(mcf_id)` where `mcf_id IS NOT NULL` (index `player_profiles_mcf_id_key`)
- `chk_oku_document_path`: `(oku_status <> 'none') = (oku_document_path IS NOT NULL)`
- `chk_oku_document_path_own_folder`: `(oku_document_path IS NULL) OR (oku_document_path ~ (('^players/' || id) || '/oku/[^/]+$'))`
- `chk_oku_rejection_reason`: `(oku_status = 'rejected') = (oku_rejection_reason IS NOT NULL)`
- `chk_oku_reviewed_at`: `(oku_status IN ('verified', 'rejected')) = (oku_reviewed_at IS NOT NULL)`
- `chk_oku_reviewed_by`: `(oku_reviewed_by IS NULL) OR (oku_reviewed_at IS NOT NULL)`
- `chk_player_contact_email_dependent_only`: `(contact_email IS NULL) OR (user_id IS NULL)`
- `chk_player_contact_email_lower`: `contact_email = lower(contact_email)`
- `chk_player_ids_positive`: `(fide_id > 0) AND (mcf_id > 0)`
- `chk_player_name_not_blank`: `(btrim(first_name) <> '') AND (btrim(last_name) <> '')`
- `chk_player_profiles_nationality_iso`: `nationality ~ '^[A-Z]{2}$'`

### fide_ratings

Monthly FIDE ratings history keyed by FIDE id (#1005). Public data, written by the service role.

| column            | data_type     | required / optional       | usage / purpose                                  |
| ----------------- | ------------- | ------------------------- | ------------------------------------------------ |
| `fide_id`         | `integer`     | required                  | FIDE player id.                                  |
| `month`           | `date`        | required                  | First day of the Malaysia month the sync ran in. |
| `standard_rating` | `smallint`    | optional                  | Standard rating (NULL when FIDE has none).       |
| `rapid_rating`    | `smallint`    | optional                  | Rapid rating (NULL when none).                   |
| `blitz_rating`    | `smallint`    | optional                  | Blitz rating (NULL when none).                   |
| `title`           | `chess_title` | optional                  | FIDE title (GM, IM, …).                          |
| `created_at`      | `timestamptz` | required, default `now()` | When the row was first written.                  |
| `updated_at`      | `timestamptz` | required, default `now()` | Last overwrite within the month.                 |

Constraints on `fide_ratings`:

- Primary key: `(fide_id, month)`
- `chk_fide_ratings_fide_id_positive`: `fide_id > 0`
- `chk_fide_ratings_month_first_day`: `month = (date_trunc('month', (month)::timestamp))::date`
- `chk_fide_ratings_positive`: `(standard_rating > 0) AND (rapid_rating > 0) AND (blitz_rating > 0)`

### mcf_ratings

Monthly MCF national ratings history keyed by MCF id (#1005).

| column       | data_type     | required / optional       | usage / purpose                               |
| ------------ | ------------- | ------------------------- | --------------------------------------------- |
| `mcf_id`     | `integer`     | required                  | MCF player id.                                |
| `month`      | `date`        | required                  | First day of the month the rating belongs to. |
| `rating`     | `smallint`    | optional                  | MCF national rating.                          |
| `created_at` | `timestamptz` | required, default `now()` | When the row was first written.               |
| `updated_at` | `timestamptz` | required, default `now()` | Last overwrite within the month.              |

Constraints on `mcf_ratings`:

- Primary key: `(mcf_id, month)`
- `chk_mcf_ratings_mcf_id_positive`: `mcf_id > 0`
- `chk_mcf_ratings_month_first_day`: `month = (date_trunc('month', (month)::timestamp))::date`
- `chk_mcf_ratings_positive`: `rating > 0`

### guardianships

A guardian (parent of a minor) or helper (carer of an adult) allowed to act for a player (#705). Audited and kept as evidence.

| column                 | data_type                           | required / optional                   | usage / purpose                                                                                    |
| ---------------------- | ----------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `id`                   | `uuid`                              | required, default `gen_random_uuid()` | Guardianship id.                                                                                   |
| `guardian_user_id`     | `uuid`                              | required                              | The account acting for the player.                                                                 |
| `dependent_player_id`  | `uuid`                              | required                              | The player acted for.                                                                              |
| `relationship`         | `guardianship_relationship`         | required                              | Parent, legal guardian, carer, coach or other.                                                     |
| `basis`                | `guardianship_basis`                | required                              | `minor` (parent/guardian of an under-18) or `authorised` (an adult player authorised this helper). |
| `status`               | `guardianship_status`               | required, default `'active'`          | `active`, `revoked`, or `claimed` (the dependent took their record over).                          |
| `terms_version`        | `varchar(20)`                       | required                              | Terms version the guardian accepted when the row was created.                                      |
| `terms_accepted_at`    | `timestamptz`                       | required                              | When those Terms were accepted.                                                                    |
| `authorisation_method` | `guardianship_authorisation_method` | optional                              | How an adult's guardianship was set up (helper invite or attestation); NULL for a minor.           |
| `created_at`           | `timestamptz`                       | required, default `now()`             | When the guardianship started.                                                                     |
| `revoked_at`           | `timestamptz`                       | optional                              | When it was revoked.                                                                               |

Constraints on `guardianships`:

- Primary key: `(id)`
- Foreign key `dependent_player_id` → `player_profiles(id)`, on delete restrict
- Foreign key `guardian_user_id` → `users(id)`, on delete restrict
- Unique `(guardian_user_id, dependent_player_id)` (`uq_guardianship_pair`)
- Unique `(dependent_player_id)` where `(status = 'active') AND (authorisation_method = 'player_invite')` (index `uq_guardianships_one_active_helper`)
- `chk_guardianship_authorisation_for_basis`: `(basis = 'minor') = (authorisation_method IS NULL)`
- `chk_guardianship_minor_relationship`: `(basis <> 'minor') OR (relationship IN ('parent', 'legal_guardian'))`
- `chk_guardianship_revoked_after_created`: `(revoked_at IS NULL) OR (revoked_at >= created_at)`
- `chk_guardianship_revoked_at`: `(status = 'revoked') = (revoked_at IS NOT NULL)`

### guardianship_age_out_notices

Which age-out email (#721) went out for which minor guardianship, so each stage is sent once. Service role only.

| column            | data_type                    | required / optional       | usage / purpose                     |
| ----------------- | ---------------------------- | ------------------------- | ----------------------------------- |
| `guardianship_id` | `uuid`                       | required                  | The minor guardianship.             |
| `stage`           | `guardianship_age_out_stage` | required                  | `upcoming`, `turned_18` or `ended`. |
| `sent_at`         | `timestamptz`                | required, default `now()` | When the notice was recorded/sent.  |

Constraints on `guardianship_age_out_notices`:

- Primary key: `(guardianship_id, stage)`
- Foreign key `guardianship_id` → `guardianships(id)`, on delete cascade

### account_claims

A guardian handing a dependent's record over to the player (#720). One row per attempt; server-only.

| column                | data_type              | required / optional           | usage / purpose                                                              |
| --------------------- | ---------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| `id`                  | `integer`              | generated (identity)          | Claim id (server-only identity).                                             |
| `dependent_player_id` | `uuid`                 | required                      | The dependent player being handed over.                                      |
| `guardian_user_id`    | `uuid`                 | required                      | The guardian who started the handover.                                       |
| `email`               | `varchar(255)`         | required                      | The player's address (lower-cased); the new account must reach this mailbox. |
| `token_hash`          | `char(64)`             | required                      | SHA-256 (hex) of the emailed token; the token itself is never stored.        |
| `status`              | `account_claim_status` | required, default `'pending'` | `pending`, `accepted` or `cancelled`.                                        |
| `created_at`          | `timestamptz`          | required, default `now()`     | When the claim was started.                                                  |
| `expires_at`          | `timestamptz`          | required                      | When the link stops working (72 hours).                                      |
| `accepted_at`         | `timestamptz`          | optional                      | When the player accepted.                                                    |
| `auth_user_id`        | `uuid`                 | optional                      | The auth user the claim was bound to on acceptance.                          |
| `cancelled_at`        | `timestamptz`          | optional                      | When the claim was cancelled (e.g. a newer one replaced it).                 |

Constraints on `account_claims`:

- Primary key: `(id)`
- Foreign key `dependent_player_id` → `player_profiles(id)`, on delete restrict
- Foreign key `guardian_user_id` → `users(id)`, on delete restrict
- Unique `(token_hash)` (`account_claims_token_hash_key`)
- Unique `(dependent_player_id)` where `status = 'pending'` (index `uq_account_claims_one_pending`)
- `chk_account_claim_accepted`: `(status = 'accepted') = ((accepted_at IS NOT NULL) AND (auth_user_id IS NOT NULL))`
- `chk_account_claim_cancelled`: `(status = 'cancelled') = (cancelled_at IS NOT NULL)`
- `chk_account_claim_email_lower`: `email = lower(email)`
- `chk_account_claim_expires_after_created`: `expires_at > created_at`

### helper_invitations

A player inviting a carer to help them (#719); accepting creates an `authorised` guardianship.

| column            | data_type                   | required / optional                   | usage / purpose                                    |
| ----------------- | --------------------------- | ------------------------------------- | -------------------------------------------------- |
| `id`              | `uuid`                      | required, default `gen_random_uuid()` | Invitation id.                                     |
| `player_user_id`  | `uuid`                      | required                              | The player who invited.                            |
| `email`           | `varchar(255)`              | required                              | Helper's address, lower-cased.                     |
| `relationship`    | `guardianship_relationship` | required                              | Relationship to the player (not `legal_guardian`). |
| `token_hash`      | `char(64)`                  | required                              | SHA-256 (hex) of the emailed token.                |
| `status`          | `invitation_status`         | required, default `'pending'`         | `pending`, `accepted`, `declined` or `revoked`.    |
| `created_at`      | `timestamptz`               | required, default `now()`             | When it was first sent.                            |
| `expires_at`      | `timestamptz`               | required                              | When it expires (72 hours after the last send).    |
| `responded_at`    | `timestamptz`               | optional                              | When it was answered.                              |
| `responded_by`    | `uuid`                      | optional                              | Who answered.                                      |
| `guardianship_id` | `uuid`                      | optional                              | Guardianship created on acceptance.                |
| `last_sent_at`    | `timestamptz`               | required, default `now()`             | Latest (re)send.                                   |

Constraints on `helper_invitations`:

- Primary key: `(id)`
- Foreign key `guardianship_id` → `guardianships(id)`, on delete restrict
- Foreign key `player_user_id` → `users(id)`, on delete restrict
- Foreign key `responded_by` → `users(id)`, on delete set null
- Unique `(token_hash)` (`helper_invitations_token_hash_key`)
- Unique `(player_user_id, email)` where `status = 'pending'` (index `idx_helper_invitations_pending`)
- `chk_helper_invitation_accepted_links_guardianship`: `(status = 'accepted') = (guardianship_id IS NOT NULL)`
- `chk_helper_invitation_email_lower`: `email = lower(email)`
- `chk_helper_invitation_expires_after_sent`: `expires_at > last_sent_at`
- `chk_helper_invitation_relationship`: `relationship <> 'legal_guardian'`
- `chk_helper_invitation_responded`: `(status = 'pending') = (responded_at IS NULL)`
- `chk_helper_invitation_responded_by`: `(responded_by IS NULL) OR (responded_at IS NOT NULL)`
- `chk_helper_invitation_sent_after_created`: `last_sent_at >= created_at`

### player_bank_accounts

Where a player's prize money goes for platform-paid prizes (#523). Same lifecycle as organization bank accounts; registered with CHIP only when a prize waits on it.

| column                 | data_type             | required / optional                   | usage / purpose                                                                     |
| ---------------------- | --------------------- | ------------------------------------- | ----------------------------------------------------------------------------------- |
| `id`                   | `uuid`                | required, default `gen_random_uuid()` | Account id; also the CHIP Send `reference`.                                         |
| `player_id`            | `uuid`                | required                              | Owning player.                                                                      |
| `bank_name`            | `varchar(100)`        | required                              | Bank display name, derived from `bank_code`.                                        |
| `bank_code`            | `varchar(11)`         | required                              | SWIFT/BIC code.                                                                     |
| `account_holder`       | `varchar(255)`        | required                              | Holder name as typed.                                                               |
| `account_number`       | `varchar(50)`         | required                              | Account number, digits only; `****1234` once redacted.                              |
| `status`               | `bank_account_status` | required, default `'pending'`         | `pending`, `verified`, `rejected` or `name_mismatch`.                               |
| `chip_bank_account_id` | `bigint`              | optional                              | CHIP Send bank account id.                                                          |
| `verified_at`          | `timestamptz`         | optional                              | When CHIP Send verified it.                                                         |
| `rejection_reason`     | `text`                | optional                              | Why verification failed.                                                            |
| `is_active`            | `boolean`             | required, default `true`              | Whether this is the current account.                                                |
| `redacted_at`          | `timestamptz`         | optional                              | When the number was masked after the player withdrew financial-data consent (#451). |
| `created_at`           | `timestamptz`         | required, default `now()`             | When it was added.                                                                  |
| `updated_at`           | `timestamptz`         | required, default `now()`             | Last update.                                                                        |
| `bank_holder_name`     | `varchar(255)`        | optional                              | Holder name CHIP Send got from the bank.                                            |
| `name_reviewed_by`     | `uuid`                | optional                              | Admin who reviewed a name mismatch.                                                 |
| `name_reviewed_at`     | `timestamptz`         | optional                              | When the mismatch was reviewed.                                                     |
| `name_review_note`     | `text`                | optional                              | The admin's reason for the decision.                                                |
| `entered_by`           | `uuid`                | optional                              | Guardian or helper who saved the details for the player; NULL if the player did.    |

Constraints on `player_bank_accounts`:

- Primary key: `(id)`
- Foreign key `entered_by` → `users(id)`, on delete set null
- Foreign key `name_reviewed_by` → `users(id)`, on delete set null
- Foreign key `player_id` → `player_profiles(id)`, on delete cascade
- Unique `(player_id)` where `is_active` (index `uniq_active_bank_account_per_player`)
- `chk_player_bank_account_number_digits`: `CASE
    WHEN (redacted_at IS NULL) THEN (account_number ~ '^[0-9]{5,20}$')
    ELSE ((account_number ~ '^\*{4}[0-9]{4}$') AND (NOT is_active))
END`
- `chk_player_bank_code_format`: `bank_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'`
- `chk_player_bank_name_review_shape`: `(name_reviewed_at IS NULL) = (name_review_note IS NULL)`
- `chk_player_bank_name_reviewed_by`: `(name_reviewed_by IS NULL) OR (name_reviewed_at IS NOT NULL)`
- `chk_player_bank_rejection_reason`: `(status = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_player_bank_verified_at`: `(status = 'verified') = (verified_at IS NOT NULL)`

### sensitive_data_consents

Append-only log of explicit consent for health (OKU) and financial (bank) data (#451). Newest row per player and category is the current position.

| column            | data_type                 | required / optional       | usage / purpose                                                            |
| ----------------- | ------------------------- | ------------------------- | -------------------------------------------------------------------------- |
| `id`              | `integer`                 | generated (identity)      | Row id; the highest is the newest.                                         |
| `player_id`       | `uuid`                    | required                  | Whose data the consent covers.                                             |
| `category`        | `sensitive_data_category` | required                  | `health` or `financial`.                                                   |
| `granted`         | `boolean`                 | required                  | True for a grant, false for a withdrawal.                                  |
| `version`         | `varchar(20)`             | optional                  | Consent wording version shown; NULL on a withdrawal.                       |
| `created_at`      | `timestamptz`             | required, default `now()` | When it was recorded.                                                      |
| `granted_by`      | `uuid`                    | optional                  | Guardian or helper who recorded it for the player; NULL if the player did. |
| `on_behalf_basis` | `guardianship_basis`      | optional                  | The guardianship basis `granted_by` acted under.                           |

Constraints on `sensitive_data_consents`:

- Primary key: `(id)`
- Foreign key `granted_by` → `users(id)`, on delete restrict
- Foreign key `player_id` → `player_profiles(id)`, on delete cascade
- `chk_consent_on_behalf`: `(granted_by IS NULL) = (on_behalf_basis IS NULL)`
- `chk_consent_version`: `granted = (version IS NOT NULL)`

## Organizations

### organizations

An organizing body (school, club, company, individual) that runs tournaments. Approved organizations are publicly readable, so nothing private is stored here.

| column                  | data_type         | required / optional                   | usage / purpose                                                                                    |
| ----------------------- | ----------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `id`                    | `uuid`            | required, default `gen_random_uuid()` | Organization id.                                                                                   |
| `name`                  | `varchar(255)`    | required                              | Display name; unique (case-insensitive) among approved, active organizations.                      |
| `description`           | `text`            | optional                              | Public description.                                                                                |
| `avatar_path`           | `varchar(255)`    | optional                              | Object path of the logo in the `avatars` bucket, in the organization's own folder.                 |
| `links`                 | `jsonb`           | optional                              | Public links, a JSON array of `{label, url}`.                                                      |
| `email`                 | `varchar(255)`    | optional                              | Public contact email.                                                                              |
| `phone`                 | `varchar(16)`     | optional                              | Public phone number in E.164 format.                                                               |
| `past_tournament_refs`  | `text`            | optional                              | Past tournaments named in the application, as evidence of experience.                              |
| `entity_type`           | `org_entity_type` | required                              | `company`, `society` or `individual`; decides which documents and registration number are needed.  |
| `registration_number`   | `varchar(100)`    | optional                              | SSM/ROS registration number; NULL for an individual. Fixed after application.                      |
| `agreement_version`     | `varchar(20)`     | optional                              | Organizer Agreement version this organization is bound by; an old version blocks money movements.  |
| `agreement_accepted_at` | `timestamptz`     | optional                              | When that agreement version was accepted.                                                          |
| `agreement_accepted_by` | `uuid`            | optional                              | Who accepted it.                                                                                   |
| `approval_status`       | `approval_status` | required, default `'pending'`         | Application state: `pending`, `approved` or `rejected` (the KYB decision).                         |
| `reviewed_by`           | `uuid`            | optional                              | Admin who decided the application.                                                                 |
| `reviewed_at`           | `timestamptz`     | optional                              | When it was decided.                                                                               |
| `rejection_reason`      | `text`            | optional                              | Why it was rejected.                                                                               |
| `created_by`            | `uuid`            | optional                              | Who applied.                                                                                       |
| `created_at`            | `timestamptz`     | required, default `now()`             | When the application was created.                                                                  |
| `updated_at`            | `timestamptz`     | required, default `now()`             | Last update.                                                                                       |
| `deleted_at`            | `timestamptz`     | optional                              | Soft-delete time.                                                                                  |
| `partnership_ended_at`  | `timestamptz`     | optional                              | When the partnership ended, starting the 1-year retention clock for verification documents (#669). |

Constraints on `organizations`:

- Primary key: `(id)`
- Foreign key `agreement_accepted_by` → `users(id)`, on delete set null
- Foreign key `created_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Unique `(lower(name))` where `(deleted_at IS NULL) AND (approval_status = 'approved')` (index `idx_organizations_name_active`)
- `chk_agreement_shape`: `(agreement_version IS NULL) = (agreement_accepted_at IS NULL)`
- `chk_organization_agreement_accepted_by`: `(agreement_accepted_by IS NULL) OR (agreement_accepted_at IS NOT NULL)`
- `chk_organization_links_array`: `jsonb_typeof(links) = 'array'`
- `chk_organization_phone_e164`: `phone ~ '^\+[1-9][0-9]{6,14}$'`
- `chk_organization_registration_number`: `(entity_type = 'individual') = (registration_number IS NULL)`
- `chk_organization_rejection_reason`: `(approval_status = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_organization_reviewed_at`: `(approval_status <> 'pending') = (reviewed_at IS NOT NULL)`
- `chk_organization_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_organizations_avatar_path_own_folder`: `(avatar_path IS NULL) OR (avatar_path ~ (('^organizations/' || id) || '/[^/]+$'))`

### organization_application_events

History of an organizer application: every submission and verdict (#582). Server-only.

| column            | data_type               | required / optional       | usage / purpose                                       |
| ----------------- | ----------------------- | ------------------------- | ----------------------------------------------------- |
| `id`              | `integer`               | generated (identity)      | Event id (server-only identity).                      |
| `organization_id` | `uuid`                  | required                  | The organization applied for.                         |
| `event`           | `org_application_event` | required                  | `submitted`, `resubmitted`, `approved` or `rejected`. |
| `reason`          | `text`                  | optional                  | The rejection reason, on `rejected` events.           |
| `actor_id`        | `uuid`                  | optional                  | Who submitted or decided.                             |
| `created_at`      | `timestamptz`           | required, default `now()` | When it happened.                                     |

Constraints on `organization_application_events`:

- Primary key: `(id)`
- Foreign key `actor_id` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- `chk_application_event_reason`: `(event = 'rejected') = (reason IS NOT NULL)`

### organization_registered_names

The legal name on the organization's registration (or the individual's own name), matched against bank holder names (#374). Server-only.

| column            | data_type      | required / optional       | usage / purpose        |
| ----------------- | -------------- | ------------------------- | ---------------------- |
| `organization_id` | `uuid`         | required                  | The organization.      |
| `registered_name` | `varchar(255)` | required                  | Legal registered name. |
| `created_at`      | `timestamptz`  | required, default `now()` | When it was recorded.  |
| `updated_at`      | `timestamptz`  | required, default `now()` | Last update.           |

Constraints on `organization_registered_names`:

- Primary key: `(organization_id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- `chk_registered_name_not_blank`: `btrim(registered_name) <> ''`

### organization_bank_accounts

Where an organization's payouts go. Superseded, never updated, so verification can't go stale; old rows stay as history.

| column                 | data_type             | required / optional                   | usage / purpose                                                               |
| ---------------------- | --------------------- | ------------------------------------- | ----------------------------------------------------------------------------- |
| `id`                   | `uuid`                | required, default `gen_random_uuid()` | Account id; also the CHIP Send `reference` when registering it.               |
| `organization_id`      | `uuid`                | required                              | Owning organization.                                                          |
| `bank_name`            | `varchar(100)`        | required                              | Bank display name, derived from `bank_code`.                                  |
| `bank_code`            | `varchar(11)`         | required                              | SWIFT/BIC code, e.g. `MBBEMYKL`.                                              |
| `account_holder`       | `varchar(255)`        | required                              | Holder name as typed.                                                         |
| `account_number`       | `varchar(50)`         | required                              | Account number, digits only.                                                  |
| `status`               | `bank_account_status` | required, default `'pending'`         | `pending`, `verified`, `rejected` or `name_mismatch` (held for admin review). |
| `chip_bank_account_id` | `bigint`              | optional                              | CHIP Send bank account id.                                                    |
| `verified_at`          | `timestamptz`         | optional                              | When CHIP Send verified it.                                                   |
| `rejection_reason`     | `text`                | optional                              | Why verification failed.                                                      |
| `is_active`            | `boolean`             | required, default `true`              | Whether this is the current account (false once superseded).                  |
| `created_by`           | `uuid`                | optional                              | Who added it.                                                                 |
| `created_at`           | `timestamptz`         | required, default `now()`             | When it was added.                                                            |
| `updated_at`           | `timestamptz`         | required, default `now()`             | Last update.                                                                  |
| `bank_holder_name`     | `varchar(255)`        | optional                              | Holder name CHIP Send got from the bank.                                      |
| `name_reviewed_by`     | `uuid`                | optional                              | Admin who reviewed a name mismatch.                                           |
| `name_reviewed_at`     | `timestamptz`         | optional                              | When the mismatch was reviewed.                                               |
| `name_review_note`     | `text`                | optional                              | The admin's reason for the decision.                                          |

Constraints on `organization_bank_accounts`:

- Primary key: `(id)`
- Foreign key `created_by` → `users(id)`, on delete set null
- Foreign key `name_reviewed_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Unique `(organization_id)` where `is_active` (index `uniq_active_bank_account_per_org`)
- Unique `(bank_code, account_number)` where `is_active` (index `uniq_active_bank_destination`)
- `chk_bank_account_number_digits`: `account_number ~ '^[0-9]{5,20}$'`
- `chk_bank_code_format`: `bank_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'`
- `chk_bank_name_review_shape`: `(name_reviewed_at IS NULL) = (name_review_note IS NULL)`
- `chk_bank_name_reviewed_by`: `(name_reviewed_by IS NULL) OR (name_reviewed_at IS NOT NULL)`
- `chk_bank_rejection_reason`: `(status = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_bank_verified_at`: `(status = 'verified') = (verified_at IS NOT NULL)`

### organization_documents

Business verification uploads (SSM/ROS extracts, letters, ID). Files live in the private `organization-documents` bucket; purged 1 year after the partnership ends.

| column              | data_type           | required / optional                   | usage / purpose                                                       |
| ------------------- | ------------------- | ------------------------------------- | --------------------------------------------------------------------- |
| `id`                | `uuid`              | required, default `gen_random_uuid()` | Document id.                                                          |
| `organization_id`   | `uuid`              | required                              | The organization the document verifies.                               |
| `doc_type`          | `org_document_type` | required                              | `ssm`, `ros`, `authorization_letter`, `identity_document` or `other`. |
| `storage_path`      | `text`              | required                              | Path of the file in the bucket.                                       |
| `original_filename` | `varchar(255)`      | optional                              | File name as uploaded.                                                |
| `uploaded_by`       | `uuid`              | optional                              | Who uploaded it.                                                      |
| `created_at`        | `timestamptz`       | required, default `now()`             | When it was uploaded.                                                 |

Constraints on `organization_documents`:

- Primary key: `(id)`
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- Foreign key `uploaded_by` → `users(id)`, on delete set null
- Unique `(storage_path)` (`uniq_organization_documents_storage_path`)

### organization_document_holds

Organizations whose documents must be kept past the retention clock (claw-back, dispute, legal hold). Service role only.

| column            | data_type     | required / optional       | usage / purpose             |
| ----------------- | ------------- | ------------------------- | --------------------------- |
| `organization_id` | `uuid`        | required                  | The organization on hold.   |
| `reason`          | `text`        | required                  | Why the documents are held. |
| `held_by`         | `uuid`        | optional                  | Who placed the hold.        |
| `held_at`         | `timestamptz` | required, default `now()` | When it was placed.         |

Constraints on `organization_document_holds`:

- Primary key: `(organization_id)`
- Foreign key `held_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- `chk_document_hold_reason`: `btrim(reason) <> ''`

### organization_memberships

Users who belong to an organization, with their organization role. Exactly one owner per organization with members.

| column            | data_type     | required / optional                | usage / purpose                                      |
| ----------------- | ------------- | ---------------------------------- | ---------------------------------------------------- |
| `organization_id` | `uuid`        | required                           | The organization.                                    |
| `user_id`         | `uuid`        | required                           | The member.                                          |
| `role_id`         | `smallint`    | required                           | Their role (organization-scope only).                |
| `role_scope`      | `role_scope`  | required, default `'organization'` | Always `organization`; part of the role foreign key. |
| `joined_at`       | `timestamptz` | required, default `now()`          | When they joined.                                    |

Constraints on `organization_memberships`:

- Primary key: `(organization_id, user_id)`
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `role_id, role_scope` → `roles(id, scope)`, on delete restrict
- Foreign key `user_id` → `users(id)`, on delete cascade
- `chk_organization_memberships_role_scope`: `role_scope = 'organization'`
- `enforce_single_owner`: constraint trigger, checked at commit

### organization_invitations

An offer of organization membership sent to an email address; nothing is granted until accepted.

| column            | data_type           | required / optional                   | usage / purpose                                                                      |
| ----------------- | ------------------- | ------------------------------------- | ------------------------------------------------------------------------------------ |
| `id`              | `uuid`              | required, default `gen_random_uuid()` | Invitation id.                                                                       |
| `organization_id` | `uuid`              | required                              | The inviting organization.                                                           |
| `email`           | `varchar(255)`      | required                              | Invited address, lower-cased; matched by mailbox.                                    |
| `role_id`         | `smallint`          | required                              | Role offered.                                                                        |
| `role_scope`      | `role_scope`        | required, default `'organization'`    | Always `organization`; part of the role foreign key.                                 |
| `token_hash`      | `char(64)`          | required                              | SHA-256 (hex) of the emailed token.                                                  |
| `status`          | `invitation_status` | required, default `'pending'`         | `pending`, `accepted`, `declined` or `revoked`. Expiry is derived from `expires_at`. |
| `invited_by`      | `uuid`              | optional                              | Who sent it.                                                                         |
| `created_at`      | `timestamptz`       | required, default `now()`             | When it was first sent (never changes).                                              |
| `expires_at`      | `timestamptz`       | required                              | When it expires.                                                                     |
| `responded_at`    | `timestamptz`       | optional                              | When it was accepted, declined or revoked.                                           |
| `responded_by`    | `uuid`              | optional                              | Who responded.                                                                       |
| `last_sent_at`    | `timestamptz`       | required, default `now()`             | Latest (re)send.                                                                     |

Constraints on `organization_invitations`:

- Primary key: `(id)`
- Foreign key `invited_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete cascade
- Foreign key `responded_by` → `users(id)`, on delete set null
- Foreign key `role_id, role_scope` → `roles(id, scope)`, on delete restrict
- Unique `(token_hash)` (`organization_invitations_token_hash_key`)
- Unique `(organization_id, email)` where `status = 'pending'` (index `uq_org_invitations_pending`)
- `chk_invitation_email_lower`: `email = lower(email)`
- `chk_invitation_expires_after_sent`: `expires_at > last_sent_at`
- `chk_invitation_responded`: `(status = 'pending') = (responded_at IS NULL)`
- `chk_invitation_responded_by`: `(responded_by IS NULL) OR (responded_at IS NOT NULL)`
- `chk_invitation_sent_after_created`: `last_sent_at >= created_at`
- `chk_organization_invitations_role_scope`: `role_scope = 'organization'`

## Tournaments

### commission_rates

Platform commission schedule (#856). The rate in effect at a moment is the latest uncancelled change effective by then.

| column         | data_type      | required / optional                   | usage / purpose                |
| -------------- | -------------- | ------------------------------------- | ------------------------------ |
| `id`           | `uuid`         | required, default `gen_random_uuid()` | Change id.                     |
| `rate`         | `numeric(5,2)` | required                              | Commission percentage.         |
| `effective_at` | `timestamptz`  | required                              | When the rate takes effect.    |
| `created_by`   | `uuid`         | optional                              | Admin who scheduled it.        |
| `created_at`   | `timestamptz`  | required, default `clock_timestamp()` | When it was scheduled.         |
| `cancelled_at` | `timestamptz`  | optional                              | When the change was cancelled. |
| `cancelled_by` | `uuid`         | optional                              | Who cancelled it.              |

Constraints on `commission_rates`:

- Primary key: `(id)`
- Foreign key `cancelled_by` → `users(id)`, on delete set null
- Foreign key `created_by` → `users(id)`, on delete set null
- `chk_commission_rates_cancelled_by`: `(cancelled_by IS NULL) OR (cancelled_at IS NOT NULL)`
- `chk_commission_rates_rate`: `(rate >= 0) AND (rate <= 100)`

### tournaments

A tournament run by an organization. Drafts may leave fields empty; publishing requires them.

| column                        | data_type                | required / optional                     | usage / purpose                                                                               |
| ----------------------------- | ------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `id`                          | `uuid`                   | required, default `gen_random_uuid()`   | Tournament id.                                                                                |
| `organization_id`             | `uuid`                   | required                                | Organizing organization.                                                                      |
| `name`                        | `varchar(255)`           | required                                | Tournament name.                                                                              |
| `slug`                        | `varchar(255)`           | optional                                | Public URL identity, assigned at publish; NULL for drafts.                                    |
| `description`                 | `text`                   | optional                                | Public description.                                                                           |
| `venue_name`                  | `varchar(255)`           | optional                                | Venue name.                                                                                   |
| `venue_state`                 | `varchar(50)`            | optional                                | State/region of the venue.                                                                    |
| `venue_address`               | `text`                   | optional                                | Venue address.                                                                                |
| `venue_country`               | `char(2)`                | required, default `'MY'`                | ISO 3166-1 alpha-2 country of the venue; decides payment rails and currency.                  |
| `timezone`                    | `varchar(64)`            | required, default `'Asia/Kuala_Lumpur'` | IANA timezone of the venue; dates and times are read in it.                                   |
| `start_date`                  | `date`                   | optional                                | First day of play (calendar date at the venue).                                               |
| `end_date`                    | `date`                   | optional                                | Last day of play.                                                                             |
| `registration_deadline`       | `timestamptz`            | optional                                | When registration is due to close.                                                            |
| `format_type`                 | `tournament_format_type` | optional                                | `classical`, `rapid` or `blitz`.                                                              |
| `rounds`                      | `smallint`               | optional                                | Number of rounds.                                                                             |
| `pairing_system`              | `pairing_system`         | optional                                | `swiss`, `round_robin` or `knockout`.                                                         |
| `base_minutes`                | `smallint`               | required, default `0`                   | Time control: base minutes.                                                                   |
| `increment_seconds`           | `smallint`               | required, default `0`                   | Time control: increment per move.                                                             |
| `delay_seconds`               | `smallint`               | required, default `0`                   | Time control: delay per move.                                                                 |
| `is_fide_rated`               | `boolean`                | required, default `false`               | Whether the tournament is FIDE rated.                                                         |
| `is_mcf_rated`                | `boolean`                | required, default `false`               | Whether it is MCF rated.                                                                      |
| `entry_fees`                  | `jsonb`                  | required                                | Entry fees: a standard fee plus optional tiers (early bird, age-based, …), JSON object.       |
| `prizes`                      | `jsonb`                  | optional                                | Declared prizes (categories with places, special prizes, funding, distribution), JSON object. |
| `restrictions`                | `jsonb`                  | optional                                | Eligibility restrictions, a JSON array of `{type, value}`.                                    |
| `max_participants`            | `integer`                | optional                                | Capacity.                                                                                     |
| `commission_rate`             | `numeric(5,2)`           | optional                                | Platform commission (%) fixed when the tournament leaves draft; NULL while a draft.           |
| `status`                      | `tournament_status`      | required, default `'draft'`             | `draft`, `pending_funding`, `published` or `cancelled`.                                       |
| `published_by`                | `uuid`                   | optional                                | Who published it.                                                                             |
| `published_at`                | `timestamptz`            | optional                                | When it was published.                                                                        |
| `registration_closed_at`      | `timestamptz`            | optional                                | Effective registration close; moved earlier when the organizer closes early.                  |
| `beneficiary_organization_id` | `uuid`                   | optional                                | Another approved organization nominated to receive the payout.                                |
| `beneficiary_accepted_at`     | `timestamptz`            | optional                                | When the beneficiary accepted the nomination.                                                 |
| `created_at`                  | `timestamptz`            | required, default `now()`               | When it was created.                                                                          |
| `updated_at`                  | `timestamptz`            | required, default `now()`               | Last update.                                                                                  |
| `funding_reminder_sent_at`    | `timestamptz`            | optional                                | When the organizer was reminded the prize pool is still unfunded (#612).                      |

Constraints on `tournaments`:

- Primary key: `(id)`
- Foreign key `beneficiary_organization_id` → `organizations(id)`, on delete restrict
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- Foreign key `published_by` → `users(id)`, on delete set null
- Unique `(slug)` (index `tournaments_slug_key`)
- `chk_beneficiary_not_self`: `(beneficiary_organization_id IS NULL) OR (beneficiary_organization_id <> organization_id)`
- `chk_beneficiary_shape`: `(beneficiary_accepted_at IS NULL) OR (beneficiary_organization_id IS NOT NULL)`
- `chk_commission_rate`: `(commission_rate >= 0) AND (commission_rate <= 100)`
- `chk_commission_rate_fixed`: `(status = 'draft') = (commission_rate IS NULL)`
- `chk_dates_order`: `end_date >= start_date`
- `chk_published_at`: `(published_at IS NULL) OR ((published_at <= registration_deadline) AND (published_at <= ((start_date)::timestamp AT TIME ZONE timezone)))`
- `chk_registration_closed_at`: `(registration_closed_at IS NULL) OR (registration_closed_at <= registration_deadline)`
- `chk_registration_deadline`: `registration_deadline <= ((start_date)::timestamp AT TIME ZONE timezone)`
- `chk_tournament_dates_set`: `(status = 'draft') OR ((start_date IS NOT NULL) AND (end_date IS NOT NULL) AND (registration_deadline IS NOT NULL))`
- `chk_tournament_draft_published_at`: `(status = 'draft') = (published_at IS NULL)`
- `chk_tournament_draft_registration_closed_at`: `(status = 'draft') = (registration_closed_at IS NULL)`
- `chk_tournament_draft_slug`: `(status = 'draft') = (slug IS NULL)`
- `chk_tournament_entry_fees_object`: `jsonb_typeof(entry_fees) = 'object'`
- `chk_tournament_format_set`: `(status = 'draft') OR ((format_type IS NOT NULL) AND (rounds IS NOT NULL) AND (pairing_system IS NOT NULL) AND (base_minutes > 0))`
- `chk_tournament_max_participants`: `max_participants > 0`
- `chk_tournament_max_participants_set`: `(status = 'draft') OR (max_participants IS NOT NULL)`
- `chk_tournament_prizes_object`: `jsonb_typeof(prizes) = 'object'`
- `chk_tournament_published_by`: `(published_by IS NULL) OR (published_at IS NOT NULL)`
- `chk_tournament_restrictions_array`: `jsonb_typeof(restrictions) = 'array'`
- `chk_tournament_venue_not_blank`: `((venue_name IS NULL) OR (btrim(venue_name) <> '')) AND ((venue_state IS NULL) OR (btrim(venue_state) <> '')) AND ((venue_address IS NULL) OR (btrim(venue_address) <> ''))`
- `chk_tournament_venue_set`: `(status = 'draft') OR ((venue_name IS NOT NULL) AND (venue_state IS NOT NULL) AND (venue_address IS NOT NULL))`
- `chk_tournaments_base_minutes`: `base_minutes >= 0`
- `chk_tournaments_delay_seconds`: `delay_seconds >= 0`
- `chk_tournaments_increment_seconds`: `increment_seconds >= 0`
- `chk_tournaments_restriction_nationality_iso`: `NOT jsonb_path_exists(restrictions, '$[*]?(@."type" == "nationality" && (@."value".type() != "string" || !(@."value" like_regex "^[A-Z]{2}$")))')`
- `chk_tournaments_rounds_positive`: `rounds > 0`
- `chk_tournaments_venue_country_iso`: `venue_country ~ '^[A-Z]{2}$'`

### tournament_schedule_items

A tournament's agenda (#524), one row per item. Written only by `replace_tournament_schedule`.

| column          | data_type      | required / optional       | usage / purpose             |
| --------------- | -------------- | ------------------------- | --------------------------- |
| `tournament_id` | `uuid`         | required                  | The tournament.             |
| `title`         | `varchar(120)` | required                  | Item title, e.g. "Round 1". |
| `starts_at`     | `timestamptz`  | required                  | Start instant.              |
| `ends_at`       | `timestamptz`  | required                  | End instant.                |
| `sort_order`    | `smallint`     | required                  | Position in the agenda.     |
| `created_at`    | `timestamptz`  | required, default `now()` | When it was created.        |
| `updated_at`    | `timestamptz`  | required, default `now()` | Last update.                |

Constraints on `tournament_schedule_items`:

- Primary key: `(tournament_id, sort_order)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- `chk_schedule_order`: `ends_at >= starts_at`
- `chk_schedule_sort_order`: `sort_order >= 0`
- `chk_schedule_title`: `btrim(title) <> ''`

### tournament_cancellation_requests

An organizer's request to cancel a published tournament; an admin approves it, which cancels and refunds.

| column             | data_type         | required / optional                   | usage / purpose                      |
| ------------------ | ----------------- | ------------------------------------- | ------------------------------------ |
| `id`               | `uuid`            | required, default `gen_random_uuid()` | Request id.                          |
| `tournament_id`    | `uuid`            | required                              | The tournament.                      |
| `requested_by`     | `uuid`            | optional                              | Organizer who asked.                 |
| `reason`           | `text`            | required                              | Organizer's reason.                  |
| `status`           | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected`. |
| `reviewed_by`      | `uuid`            | optional                              | Admin who decided.                   |
| `reviewed_at`      | `timestamptz`     | optional                              | When it was decided.                 |
| `rejection_reason` | `text`            | optional                              | Admin's reason for rejecting.        |
| `created_at`       | `timestamptz`     | required, default `now()`             | When it was filed.                   |
| `updated_at`       | `timestamptz`     | required, default `now()`             | Last update.                         |

Constraints on `tournament_cancellation_requests`:

- Primary key: `(id)`
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Unique `(tournament_id)` where `status = 'pending'` (index `uniq_pending_cancellation_per_tournament`)
- `chk_cancellation_reason`: `btrim(reason) <> ''`
- `chk_cancellation_rejection_reason`: `(status = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_cancellation_review_shape`: `(status <> 'pending') = (reviewed_at IS NOT NULL)`
- `chk_cancellation_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= created_at)`
- `chk_cancellation_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`

### tournament_reschedule_requests

An organizer's request to move a paid tournament's dates (#592); approval opens a keep-or-refund choice for players.

| column             | data_type         | required / optional                   | usage / purpose                             |
| ------------------ | ----------------- | ------------------------------------- | ------------------------------------------- |
| `id`               | `uuid`            | required, default `gen_random_uuid()` | Request id.                                 |
| `tournament_id`    | `uuid`            | required                              | The tournament.                             |
| `requested_by`     | `uuid`            | optional                              | Organizer who asked.                        |
| `reason`           | `text`            | required                              | Why the dates move.                         |
| `old_start_date`   | `date`            | required                              | Original first day.                         |
| `old_end_date`     | `date`            | required                              | Original last day.                          |
| `new_start_date`   | `date`            | required                              | Requested first day.                        |
| `new_end_date`     | `date`            | required                              | Requested last day.                         |
| `status`           | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected`.        |
| `reviewed_by`      | `uuid`            | optional                              | Admin who decided.                          |
| `reviewed_at`      | `timestamptz`     | optional                              | When it was decided.                        |
| `rejection_reason` | `text`            | optional                              | Why it was rejected.                        |
| `choice_deadline`  | `timestamptz`     | optional                              | When players' keep-or-refund choice closes. |
| `created_at`       | `timestamptz`     | required, default `now()`             | When it was filed.                          |
| `updated_at`       | `timestamptz`     | required, default `now()`             | Last update.                                |

Constraints on `tournament_reschedule_requests`:

- Primary key: `(id)`
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- Unique `(tournament_id)` where `status = 'pending'` (index `uniq_pending_reschedule_per_tournament`)
- `chk_reschedule_choice_deadline`: `(status = 'approved') = (choice_deadline IS NOT NULL)`
- `chk_reschedule_moves`: `(new_start_date <> old_start_date) OR (new_end_date <> old_end_date)`
- `chk_reschedule_new_dates_order`: `new_end_date >= new_start_date`
- `chk_reschedule_old_dates_order`: `old_end_date >= old_start_date`
- `chk_reschedule_reason`: `btrim(reason) <> ''`
- `chk_reschedule_rejection_reason`: `(status = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_reschedule_review_shape`: `(status = 'pending') = (reviewed_at IS NULL)`
- `chk_reschedule_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= created_at)`
- `chk_reschedule_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`

### tournament_reschedule_choices

Each confirmed player's answer to an approved reschedule (#592). No answer counts as keep.

| column            | data_type           | required / optional | usage / purpose                           |
| ----------------- | ------------------- | ------------------- | ----------------------------------------- |
| `request_id`      | `uuid`              | required            | The reschedule request.                   |
| `registration_id` | `uuid`              | required            | The player's registration.                |
| `choice`          | `reschedule_choice` | optional            | `keep` or `refund`; NULL = no answer yet. |
| `chosen_by`       | `uuid`              | optional            | Who answered.                             |
| `chosen_at`       | `timestamptz`       | optional            | When they answered.                       |
| `refund_id`       | `uuid`              | optional            | The refund queued for a `refund` choice.  |

Constraints on `tournament_reschedule_choices`:

- Primary key: `(request_id, registration_id)`
- Foreign key `chosen_by` → `users(id)`, on delete set null
- Foreign key `refund_id` → `refunds(id)`, on delete restrict
- Foreign key `registration_id` → `registrations(id)`, on delete restrict
- Foreign key `request_id` → `tournament_reschedule_requests(id)`, on delete cascade
- `chk_reschedule_choice_chosen_by`: `(chosen_by IS NULL) OR (chosen_at IS NOT NULL)`
- `chk_reschedule_choice_refund`: `(NOT (choice IS DISTINCT FROM 'refund')) = (refund_id IS NOT NULL)`
- `chk_reschedule_choice_shape`: `(choice IS NULL) = (chosen_at IS NULL)`

### registrations

A player's place in a tournament, and its payment state.

| column                | data_type                          | required / optional                   | usage / purpose                                                                       |
| --------------------- | ---------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------- |
| `id`                  | `uuid`                             | required, default `gen_random_uuid()` | Registration id.                                                                      |
| `player_id`           | `uuid`                             | optional                              | The participant.                                                                      |
| `tournament_id`       | `uuid`                             | required                              | The tournament.                                                                       |
| `fee_tier`            | `registration_fee_tier`            | required                              | Fee tier of the current payment attempt (history is on `payments.fee_tier`).          |
| `status`              | `registration_status`              | required, default `'pending_payment'` | `pending_payment`, `failed_payment`, `cancelled_payment`, `confirmed` or `withdrawn`. |
| `registered_at`       | `timestamptz`                      | required, default `now()`             | When registration started.                                                            |
| `confirmed_at`        | `timestamptz`                      | optional                              | When payment was confirmed.                                                           |
| `cancelled_at`        | `timestamptz`                      | optional                              | When the system cancelled it or the player withdrew after a reschedule.               |
| `cancellation_reason` | `registration_cancellation_reason` | optional                              | Why: `checkout_superseded`, `payment_expired` or `rescheduled_refund`.                |
| `current_payment_id`  | `uuid`                             | optional                              | The live payment attempt in the ledger.                                               |

Constraints on `registrations`:

- Primary key: `(id)`
- Foreign key `current_payment_id` → `payments(id)`, on delete set null
- Foreign key `player_id` → `player_profiles(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(player_id, tournament_id)` (`registrations_player_id_tournament_id_key`)
- `chk_cancelled_at`: `(cancelled_at IS NULL) OR (cancelled_at >= registered_at)`
- `chk_cancelled_fields_consistent`: `(status IN ('cancelled_payment', 'withdrawn')) = (cancelled_at IS NOT NULL)`
- `chk_confirmed_at`: `(confirmed_at IS NULL) OR (confirmed_at >= registered_at)`
- `chk_registration_cancellation_reason`: `(cancellation_reason IS NULL) = (cancelled_at IS NULL)`
- `chk_registration_confirmed_shape`: `(status IN ('confirmed', 'withdrawn')) = (confirmed_at IS NOT NULL)`

## Money

### checkout_attempts

One CHIP purchase covering one or more registrations in one tournament (#506). Line items are `payments` rows.

| column              | data_type        | required / optional                   | usage / purpose                                |
| ------------------- | ---------------- | ------------------------------------- | ---------------------------------------------- |
| `id`                | `uuid`           | required, default `gen_random_uuid()` | Attempt id.                                    |
| `tournament_id`     | `uuid`           | required                              | The tournament.                                |
| `payer_user_id`     | `uuid`           | optional                              | Who started the attempt and whose money it is. |
| `status`            | `payment_status` | required, default `'pending'`         | `pending`, `paid` or `failed`.                 |
| `total_gross_cents` | `integer`        | required                              | Total charged, in cents.                       |
| `currency`          | `char(3)`        | required, default `'MYR'`             | ISO 4217 currency code.                        |
| `chip_purchase_id`  | `varchar(255)`   | optional                              | CHIP purchase id.                              |
| `checkout_url`      | `text`           | optional                              | CHIP checkout link.                            |
| `payment_method`    | `varchar(50)`    | optional                              | Payment method CHIP reported (FPX, card, …).   |
| `due_at`            | `timestamptz`    | required                              | When the payment window (seat hold) ends.      |
| `paid_at`           | `timestamptz`    | optional                              | When it was paid.                              |
| `created_at`        | `timestamptz`    | required, default `now()`             | When the attempt started.                      |

Constraints on `checkout_attempts`:

- Primary key: `(id)`
- Foreign key `payer_user_id` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(chip_purchase_id)` where `chip_purchase_id IS NOT NULL` (index `idx_checkout_attempts_chip_purchase`)
- `checkout_attempts_total_gross_cents_check`: `total_gross_cents >= 0`
- `chk_checkout_attempt_currency`: `currency ~ '^[A-Z]{3}$'`
- `chk_checkout_attempt_paid_at`: `(status = 'paid') = (paid_at IS NOT NULL)`

### payments

The money ledger: one row per money movement (registration, refund, payout, prize, funding, return, chargeback, adjustment).

| column                | data_type               | required / optional                   | usage / purpose                                                            |
| --------------------- | ----------------------- | ------------------------------------- | -------------------------------------------------------------------------- |
| `id`                  | `uuid`                  | required, default `gen_random_uuid()` | Ledger row id.                                                             |
| `type`                | `payment_type`          | required                              | Kind of movement.                                                          |
| `tournament_id`       | `uuid`                  | required                              | Tournament the money belongs to.                                           |
| `registration_id`     | `uuid`                  | optional                              | Registration, for registration/refund/chargeback rows.                     |
| `checkout_attempt_id` | `uuid`                  | optional                              | The purchase a registration line item belongs to.                          |
| `user_id`             | `uuid`                  | optional                              | The payer or receiver account.                                             |
| `organization_id`     | `uuid`                  | required                              | The organizing organization, always (even when a beneficiary is paid).     |
| `gross_amount_cents`  | `integer`               | required                              | What the payer paid.                                                       |
| `platform_fee_cents`  | `integer`               | required, default `0`                 | Platform commission, borne by the organizer.                               |
| `net_amount_cents`    | `integer`               | required                              | What the recipient nets (gross − fee).                                     |
| `fee_tier`            | `registration_fee_tier` | optional                              | Fee tier as charged, on registration rows.                                 |
| `currency`            | `char(3)`               | required, default `'MYR'`             | ISO 4217 currency code.                                                    |
| `payment_method`      | `varchar(50)`           | optional                              | Payment method.                                                            |
| `status`              | `payment_status`        | required, default `'pending'`         | `pending`, `paid` or `failed`.                                             |
| `paid_at`             | `timestamptz`           | optional                              | When it was paid.                                                          |
| `created_at`          | `timestamptz`           | required, default `now()`             | When the row was created.                                                  |
| `chargeback_id`       | `uuid`                  | optional                              | The chargeback a chargeback row books.                                     |
| `manual_reference`    | `text`                  | optional                              | Bank/transfer reference for an adjustment (money the organizer paid back). |

Constraints on `payments`:

- Primary key: `(id)`
- Foreign key `chargeback_id` → `chargebacks(id)`, on delete restrict
- Foreign key `checkout_attempt_id` → `checkout_attempts(id)`, on delete restrict
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- Foreign key `registration_id` → `registrations(id)`, on delete restrict
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Foreign key `user_id` → `users(id)`, on delete set null
- Unique `(registration_id)` where `(type = 'refund') AND (status = 'paid')` (index `uniq_paid_refund_per_registration`)
- `chk_chargeback_payment_link`: `(type = 'chargeback') = (chargeback_id IS NOT NULL)`
- `chk_payment_adjustment_shape`: `(type <> 'adjustment') OR ((registration_id IS NULL) AND (checkout_attempt_id IS NULL) AND (user_id IS NULL) AND (gross_amount_cents > 0) AND (platform_fee_cents = 0))`
- `chk_payment_currency`: `currency ~ '^[A-Z]{3}$'`
- `chk_payment_fee_tier`: `(type = 'registration') = (fee_tier IS NOT NULL)`
- `chk_payment_manual_reference`: `(type = 'adjustment') = (manual_reference IS NOT NULL)`
- `chk_payment_manual_reference_not_blank`: `(manual_reference IS NULL) OR (btrim(manual_reference) <> '')`
- `chk_payment_net_amount`: `net_amount_cents = (gross_amount_cents - platform_fee_cents)`
- `chk_payment_paid_at`: `(status = 'paid') = (paid_at IS NOT NULL)`
- `chk_payment_registration_link`: `(type NOT IN ('registration', 'refund')) OR (registration_id IS NOT NULL)`
- `chk_registration_payment_attempt`: `(type = 'registration') = (checkout_attempt_id IS NOT NULL)`

### refunds

A refund of a registration (cancellation, reschedule, or done in the CHIP dashboard). State is derived from the timestamps.

| column                | data_type       | required / optional                   | usage / purpose                                                       |
| --------------------- | --------------- | ------------------------------------- | --------------------------------------------------------------------- |
| `id`                  | `uuid`          | required, default `gen_random_uuid()` | Refund id.                                                            |
| `registration_id`     | `uuid`          | required                              | The refunded registration.                                            |
| `refund_amount_cents` | `integer`       | required                              | Amount refunded.                                                      |
| `reason`              | `refund_reason` | required                              | `tournament_cancelled`, `tournament_rescheduled` or `chip_dashboard`. |
| `requested_by`        | `uuid`          | optional                              | Who triggered it.                                                     |
| `requested_at`        | `timestamptz`   | required, default `now()`             | When it was queued.                                                   |
| `chip_refund_id`      | `varchar(255)`  | optional                              | CHIP refund id.                                                       |
| `processed_at`        | `timestamptz`   | optional                              | When the money went back (settled).                                   |
| `failed_at`           | `timestamptz`   | optional                              | When CHIP first reported a failure (kept after a retry).              |
| `last_fired_at`       | `timestamptz`   | optional                              | When the app last asked CHIP for it.                                  |
| `payment_id`          | `uuid`          | optional                              | The `refund` ledger row, once settled.                                |

Constraints on `refunds`:

- Primary key: `(id)`
- Foreign key `payment_id` → `payments(id)`, on delete restrict
- Foreign key `registration_id` → `registrations(id)`, on delete restrict
- Foreign key `requested_by` → `users(id)`, on delete set null
- Unique `(registration_id)` (index `uniq_refund_per_registration`)
- `chk_refund_amount_positive`: `refund_amount_cents > 0`
- `chk_refund_settled_shape`: `(processed_at IS NULL) = (payment_id IS NULL)`

### payouts

Money out to an organization via CHIP Send, one row per attempt. A failed payout is terminal; a retry is a new row.

| column                      | data_type         | required / optional                   | usage / purpose                                                   |
| --------------------------- | ----------------- | ------------------------------------- | ----------------------------------------------------------------- |
| `id`                        | `uuid`            | required, default `gen_random_uuid()` | Payout id; also the CHIP Send `reference` (idempotency key).      |
| `tournament_id`             | `uuid`            | required                              | The tournament.                                                   |
| `organization_id`           | `uuid`            | required                              | The organizing organization, always.                              |
| `recipient_organization_id` | `uuid`            | required                              | Who is paid: the organizer or its accepted beneficiary.           |
| `bank_account_id`           | `uuid`            | optional                              | Bank account the money went to.                                   |
| `kind`                      | `payout_kind`     | required                              | `automatic` (after the tournament) or `early` (requested).        |
| `request_seq`               | `smallint`        | optional                              | 1 or 2 for early payouts (max two).                               |
| `superseded_by`             | `uuid`            | optional                              | The retry that replaced this payout.                              |
| `amount_cents`              | `integer`         | required                              | Amount that may be sent.                                          |
| `settled_amount_cents`      | `integer`         | optional                              | Amount CHIP says actually left.                                   |
| `approval`                  | `approval_status` | required, default `'pending'`         | `pending`, `approved` or `rejected` (early payouts are reviewed). |
| `status`                    | `payout_status`   | required, default `'pending'`         | `pending`, `processing`, `paid` or `failed`.                      |
| `reason`                    | `text`            | optional                              | Organizer's reason for an early payout.                           |
| `requested_by`              | `uuid`            | optional                              | Who requested it.                                                 |
| `reviewed_by`               | `uuid`            | optional                              | Admin who reviewed an early payout.                               |
| `reviewed_at`               | `timestamptz`     | optional                              | When it was reviewed.                                             |
| `rejection_reason`          | `text`            | optional                              | Why it was rejected.                                              |
| `chip_send_instruction_id`  | `bigint`          | optional                              | CHIP Send instruction id.                                         |
| `chip_send_limit_id`        | `bigint`          | optional                              | CHIP Send budget allocation id.                                   |
| `chip_receipt_url`          | `text`            | optional                              | CHIP receipt link.                                                |
| `failure_reason`            | `text`            | optional                              | Why it failed.                                                    |
| `payment_id`                | `uuid`            | optional                              | The `organizer_payout` ledger row, once paid.                     |
| `processed_at`              | `timestamptz`     | optional                              | When it was settled (paid or failed).                             |
| `created_at`                | `timestamptz`     | required, default `now()`             | When it was created.                                              |
| `updated_at`                | `timestamptz`     | required, default `now()`             | Last update.                                                      |

Constraints on `payouts`:

- Primary key: `(id)`
- Foreign key `bank_account_id` → `organization_bank_accounts(id)`, on delete restrict
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- Foreign key `payment_id` → `payments(id)`, on delete restrict
- Foreign key `recipient_organization_id` → `organizations(id)`, on delete restrict
- Foreign key `requested_by` → `users(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Foreign key `superseded_by` → `payouts(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(tournament_id)` where `(kind = 'automatic') AND (status IN ('pending', 'processing'))` (index `uniq_automatic_payout_per_tournament`)
- Unique `(tournament_id, request_seq)` where `(kind = 'early') AND (approval <> 'rejected') AND (status <> 'failed') AND (superseded_by IS NULL)` (index `uniq_early_payout_seq_per_tournament`)
- Unique `(tournament_id)` where `(kind = 'early') AND (approval <> 'rejected') AND (status IN ('pending', 'processing'))` (index `uniq_live_early_payout_per_tournament`)
- Unique `(chip_send_instruction_id)` where `chip_send_instruction_id IS NOT NULL` (index `uniq_payouts_chip_send_instruction`)
- `chk_payout_amount_positive`: `amount_cents > 0`
- `chk_payout_auto_shape`: `(kind <> 'automatic') OR ((approval = 'approved') AND (request_seq IS NULL))`
- `chk_payout_early_shape`: `(kind <> 'early') OR ((reason IS NOT NULL) AND ((request_seq >= 1) AND (request_seq <= 2)))`
- `chk_payout_failure_reason`: `(status = 'failed') = (failure_reason IS NOT NULL)`
- `chk_payout_paid_shape`: `(status <> 'paid') OR ((payment_id IS NOT NULL) AND (settled_amount_cents IS NOT NULL))`
- `chk_payout_payment`: `(status = 'paid') = (payment_id IS NOT NULL)`
- `chk_payout_processed_at`: `(status IN ('paid', 'failed')) = (processed_at IS NOT NULL)`
- `chk_payout_reason`: `(kind = 'early') = (reason IS NOT NULL)`
- `chk_payout_rejection_reason`: `(approval = 'rejected') = (rejection_reason IS NOT NULL)`
- `chk_payout_review_shape`: `((kind = 'early') AND (approval <> 'pending')) = (reviewed_at IS NOT NULL)`
- `chk_payout_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= created_at)`
- `chk_payout_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_payout_settled_amount`: `(status = 'paid') = (settled_amount_cents IS NOT NULL)`
- `chk_payout_superseded_failed`: `(superseded_by IS NULL) OR (status IN ('failed', 'paid'))`

### chargebacks

A payer's dispute that CHIP charged back (#916), one row per CHIP payment. The organizer bears the loss; an open one blocks payouts.

| column                     | data_type           | required / optional                   | usage / purpose                                          |
| -------------------------- | ------------------- | ------------------------------------- | -------------------------------------------------------- |
| `id`                       | `uuid`              | required, default `gen_random_uuid()` | Chargeback id.                                           |
| `chip_payment_id`          | `varchar(255)`      | required                              | CHIP payment id of the chargeback.                       |
| `reversal_chip_payment_id` | `varchar(255)`      | optional                              | CHIP payment id of the reversal, if the dispute was won. |
| `chip_purchase_id`         | `varchar(255)`      | required                              | CHIP purchase that was disputed.                         |
| `tournament_id`            | `uuid`              | required                              | The tournament.                                          |
| `checkout_attempt_id`      | `uuid`              | optional                              | The disputed registration purchase.                      |
| `prize_funding_id`         | `uuid`              | optional                              | The disputed sponsor payment.                            |
| `amount_cents`             | `integer`           | required                              | Amount charged back.                                     |
| `payment_method`           | `varchar(50)`       | optional                              | Payment method.                                          |
| `status`                   | `chargeback_status` | required, default `'open'`            | `open`, `reversed` or `lost`.                            |
| `opened_at`                | `timestamptz`       | required, default `now()`             | When CHIP reported it.                                   |
| `resolved_at`              | `timestamptz`       | optional                              | When it was reversed or closed as lost.                  |
| `resolved_by`              | `uuid`              | optional                              | Admin who closed it.                                     |

Constraints on `chargebacks`:

- Primary key: `(id)`
- Foreign key `checkout_attempt_id` → `checkout_attempts(id)`, on delete restrict
- Foreign key `prize_funding_id` → `prize_fundings(id)`, on delete restrict
- Foreign key `resolved_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(chip_payment_id)` (`chargebacks_chip_payment_id_key`)
- Unique `(reversal_chip_payment_id)` (`chargebacks_reversal_chip_payment_id_key`)
- `chk_chargeback_amount_positive`: `amount_cents > 0`
- `chk_chargeback_one_purchase`: `(checkout_attempt_id IS NULL) <> (prize_funding_id IS NULL)`
- `chk_chargeback_resolved_by`: `(resolved_by IS NULL) OR (resolved_at IS NOT NULL)`
- `chk_chargeback_resolved_shape`: `(status = 'open') = (resolved_at IS NULL)`

## Prizes

### prize_funder_contacts

Where each sponsor's payment link is emailed for a platform-paid prize pool (#523). Kept out of the public `tournaments.prizes`.

| column          | data_type      | required / optional       | usage / purpose                                                 |
| --------------- | -------------- | ------------------------- | --------------------------------------------------------------- |
| `tournament_id` | `uuid`         | required                  | The tournament.                                                 |
| `funder_name`   | `varchar(255)` | required                  | Sponsor name as written in the prizes.                          |
| `funder_email`  | `varchar(255)` | required                  | Sponsor's email address.                                        |
| `created_at`    | `timestamptz`  | required, default `now()` | When it was added.                                              |
| `updated_at`    | `timestamptz`  | required, default `now()` | Last update.                                                    |
| `funder_key`    | `varchar(255)` | generated                 | Normalised funder name (lower-cased, trimmed); part of the key. |

Constraints on `prize_funder_contacts`:

- Primary key: `(tournament_id, funder_key)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade
- `chk_prize_funder_contact_email`: `funder_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'`
- `chk_prize_funder_contact_name`: `btrim(funder_name) <> ''`

### prize_fundings

Sponsor money paid in for a platform-paid prize pool (#523), one row per contribution and CHIP purchase.

| column             | data_type        | required / optional                   | usage / purpose                                 |
| ------------------ | ---------------- | ------------------------------------- | ----------------------------------------------- |
| `id`               | `uuid`           | required, default `gen_random_uuid()` | Funding id; also the CHIP purchase `reference`. |
| `tournament_id`    | `uuid`           | required                              | The tournament.                                 |
| `funder_name`      | `varchar(255)`   | required                              | Sponsor name.                                   |
| `funder_email`     | `varchar(255)`   | required                              | Sponsor email.                                  |
| `amount_cents`     | `integer`        | required                              | Amount requested.                               |
| `status`           | `payment_status` | required, default `'pending'`         | `pending`, `paid` or `failed`.                  |
| `chip_purchase_id` | `varchar(255)`   | optional                              | CHIP purchase id.                               |
| `checkout_url`     | `text`           | optional                              | Payment link sent to the sponsor.               |
| `payment_method`   | `varchar(50)`    | optional                              | Payment method.                                 |
| `payment_id`       | `uuid`           | optional                              | The `prize_funding` ledger row, once paid.      |
| `paid_at`          | `timestamptz`    | optional                              | When it was paid.                               |
| `cancelled_at`     | `timestamptz`    | optional                              | When the request was superseded or withdrawn.   |
| `created_by`       | `uuid`           | optional                              | Who created it.                                 |
| `created_at`       | `timestamptz`    | required, default `now()`             | When it was created.                            |
| `updated_at`       | `timestamptz`    | required, default `now()`             | Last update.                                    |

Constraints on `prize_fundings`:

- Primary key: `(id)`
- Foreign key `created_by` → `users(id)`, on delete set null
- Foreign key `payment_id` → `payments(id)`, on delete restrict
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(chip_purchase_id)` where `chip_purchase_id IS NOT NULL` (index `uniq_prize_fundings_chip_purchase`)
- `chk_prize_funding_amount_positive`: `amount_cents > 0`
- `chk_prize_funding_email`: `funder_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'`
- `chk_prize_funding_funder_name`: `btrim(funder_name) <> ''`
- `chk_prize_funding_paid_shape`: `(status = 'paid') = ((payment_id IS NOT NULL) AND (paid_at IS NOT NULL))`

### prize_awards

Money out of a platform-paid prize pool to a winner via CHIP Send (#523). An admin approves each award before money moves.

| column                     | data_type            | required / optional                   | usage / purpose                                                       |
| -------------------------- | -------------------- | ------------------------------------- | --------------------------------------------------------------------- |
| `id`                       | `uuid`               | required, default `gen_random_uuid()` | Award id; also the CHIP Send `reference`.                             |
| `tournament_id`            | `uuid`               | required                              | The tournament.                                                       |
| `organization_id`          | `uuid`               | required                              | The organizing organization.                                          |
| `player_id`                | `uuid`               | optional                              | The winner.                                                           |
| `bank_account_id`          | `uuid`               | optional                              | Bank account the prize was sent to (snapshotted at send).             |
| `category`                 | `varchar(255)`       | required                              | Prize category (or special prize name).                               |
| `place`                    | `varchar(50)`        | optional                              | Place within the category; NULL for a special prize.                  |
| `amount_cents`             | `integer`            | required                              | Prize amount.                                                         |
| `settled_amount_cents`     | `integer`            | optional                              | Amount CHIP says actually left.                                       |
| `approval`                 | `approval_status`    | required, default `'pending'`         | `pending`, `approved` or `rejected` (also used for withdrawn awards). |
| `status`                   | `payout_status`      | required, default `'pending'`         | `pending`, `processing`, `paid` or `failed`.                          |
| `entered_by`               | `uuid`               | optional                              | Organizer who entered the winner.                                     |
| `reviewed_by`              | `uuid`               | optional                              | Admin who reviewed.                                                   |
| `reviewed_at`              | `timestamptz`        | optional                              | When it was reviewed.                                                 |
| `rejection_reason`         | `text`               | optional                              | Why it was rejected.                                                  |
| `chip_send_instruction_id` | `bigint`             | optional                              | CHIP Send instruction id.                                             |
| `chip_send_limit_id`       | `bigint`             | optional                              | CHIP Send budget allocation id.                                       |
| `chip_receipt_url`         | `text`               | optional                              | CHIP receipt link.                                                    |
| `failure_reason`           | `text`               | optional                              | Why it failed.                                                        |
| `payment_id`               | `uuid`               | optional                              | The `player_prize` ledger row, once paid.                             |
| `processed_at`             | `timestamptz`        | optional                              | When it was settled.                                                  |
| `created_at`               | `timestamptz`        | required, default `now()`             | When it was entered.                                                  |
| `updated_at`               | `timestamptz`        | required, default `now()`             | Last update.                                                          |
| `withdrawn_by`             | `uuid`               | optional                              | Organizer who took the award back before review.                      |
| `withdrawn_at`             | `timestamptz`        | optional                              | When it was withdrawn.                                                |
| `payee_player_id`          | `uuid`               | optional                              | Whose account was paid: the winner, or a minor winner's guardian.     |
| `payee_reason`             | `prize_payee_reason` | optional                              | `winner` or `guardian_of_minor`.                                      |
| `forfeited_at`             | `timestamptz`        | optional                              | When an unclaimed award was forfeited at the claim deadline.          |

Constraints on `prize_awards`:

- Primary key: `(id)`
- Foreign key `bank_account_id` → `player_bank_accounts(id)`, on delete set null
- Foreign key `entered_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete restrict
- Foreign key `payee_player_id` → `player_profiles(id)`, on delete set null
- Foreign key `payment_id` → `payments(id)`, on delete restrict
- Foreign key `player_id` → `player_profiles(id)`, on delete set null
- Foreign key `reviewed_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Foreign key `withdrawn_by` → `users(id)`, on delete set null
- Unique `(tournament_id, category, COALESCE(place, ''), player_id)` where `(approval <> 'rejected') AND (status <> 'failed')` (index `uniq_live_prize_award`)
- Unique `(chip_send_instruction_id)` where `chip_send_instruction_id IS NOT NULL` (index `uniq_prize_awards_chip_send_instruction`)
- `chk_prize_award_amount_positive`: `amount_cents > 0`
- `chk_prize_award_failure_reason`: `(status = 'failed') = (failure_reason IS NOT NULL)`
- `chk_prize_award_forfeited_shape`: `(forfeited_at IS NULL) OR ((approval = 'approved') AND (status = 'failed') AND (payment_id IS NULL) AND (chip_send_instruction_id IS NULL))`
- `chk_prize_award_moves_approved`: `(status = 'pending') OR (approval = 'approved')`
- `chk_prize_award_paid_shape`: `(status <> 'paid') OR ((payment_id IS NOT NULL) AND (settled_amount_cents IS NOT NULL))`
- `chk_prize_award_payee_reason`: `((payee_player_id IS NULL) AND (bank_account_id IS NULL)) OR (payee_reason IS NOT NULL)`
- `chk_prize_award_payment`: `(status = 'paid') = (payment_id IS NOT NULL)`
- `chk_prize_award_rejection_reason`: `((approval = 'rejected') AND (withdrawn_at IS NULL)) = (rejection_reason IS NOT NULL)`
- `chk_prize_award_review_shape`: `((approval <> 'pending') AND (withdrawn_at IS NULL)) = (reviewed_at IS NOT NULL)`
- `chk_prize_award_reviewed_at`: `(reviewed_at IS NULL) OR (reviewed_at >= created_at)`
- `chk_prize_award_reviewed_by`: `(reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)`
- `chk_prize_award_settled_amount`: `(status = 'paid') = (settled_amount_cents IS NOT NULL)`
- `chk_prize_award_withdrawn_by`: `(withdrawn_by IS NULL) OR (withdrawn_at IS NOT NULL)`
- `chk_prize_award_withdrawn_shape`: `(withdrawn_at IS NULL) OR ((approval = 'rejected') AND (reviewed_at IS NULL) AND (rejection_reason IS NULL))`

### prize_returns

Prize pool money going back to a sponsor (#610), pro rata, one row per paid funding per return.

| column             | data_type             | required / optional                   | usage / purpose                                   |
| ------------------ | --------------------- | ------------------------------------- | ------------------------------------------------- |
| `id`               | `uuid`                | required, default `gen_random_uuid()` | Return id.                                        |
| `tournament_id`    | `uuid`                | required                              | The tournament.                                   |
| `prize_funding_id` | `uuid`                | required                              | The sponsor payment being partly refunded.        |
| `amount_cents`     | `integer`             | required                              | Amount returned.                                  |
| `reason`           | `prize_return_reason` | required                              | `tournament_cancelled` or `not_awarded`.          |
| `queued_at`        | `timestamptz`         | required, default `now()`             | When it was queued.                               |
| `last_fired_at`    | `timestamptz`         | optional                              | When the app last asked CHIP to refund it.        |
| `failed_at`        | `timestamptz`         | optional                              | When CHIP first reported a failure.               |
| `chip_refund_id`   | `varchar(255)`        | optional                              | CHIP refund id.                                   |
| `payment_id`       | `uuid`                | optional                              | The `prize_return` ledger row, once settled.      |
| `processed_at`     | `timestamptz`         | optional                              | When it was settled.                              |
| `recorded_by`      | `uuid`                | optional                              | Admin who recorded a return made outside the app. |
| `manual_reference` | `text`                | optional                              | Transfer reference of a return recorded by hand.  |

Constraints on `prize_returns`:

- Primary key: `(id)`
- Foreign key `payment_id` → `payments(id)`, on delete restrict
- Foreign key `prize_funding_id` → `prize_fundings(id)`, on delete restrict
- Foreign key `recorded_by` → `users(id)`, on delete set null
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(chip_refund_id)` where `chip_refund_id IS NOT NULL` (index `uniq_prize_return_chip_refund`)
- `chk_prize_return_amount_positive`: `amount_cents > 0`
- `chk_prize_return_manual_shape`: `(manual_reference IS NULL) OR ((processed_at IS NOT NULL) AND (btrim(manual_reference) <> ''))`
- `chk_prize_return_recorded_by`: `(recorded_by IS NULL) OR (manual_reference IS NOT NULL)`
- `chk_prize_return_settled_shape`: `(processed_at IS NULL) = (payment_id IS NULL)`

### tournament_winners

Winners of declared prizes that move no money through the platform (#831). Platform-paid money prizes use `prize_awards` instead.

| column          | data_type      | required / optional                   | usage / purpose                         |
| --------------- | -------------- | ------------------------------------- | --------------------------------------- |
| `id`            | `uuid`         | required, default `gen_random_uuid()` | Row id.                                 |
| `tournament_id` | `uuid`         | required                              | The tournament.                         |
| `category`      | `varchar(255)` | required                              | Prize category (or special prize name). |
| `place`         | `varchar(50)`  | optional                              | Place; NULL for a special prize.        |
| `player_id`     | `uuid`         | required                              | The winner.                             |
| `entered_by`    | `uuid`         | optional                              | Who entered the winner.                 |
| `entered_at`    | `timestamptz`  | required, default `now()`             | When the winner was entered.            |

Constraints on `tournament_winners`:

- Primary key: `(id)`
- Foreign key `entered_by` → `users(id)`, on delete set null
- Foreign key `player_id` → `player_profiles(id)`, on delete cascade
- Foreign key `tournament_id` → `tournaments(id)`, on delete restrict
- Unique `(tournament_id, category, COALESCE(place, ''), player_id)` (index `uniq_tournament_winner`)

### winner_reminders

Winner-entry reminder emails sent to organizers (#832), one row per tournament and stage.

| column          | data_type               | required / optional       | usage / purpose               |
| --------------- | ----------------------- | ------------------------- | ----------------------------- |
| `tournament_id` | `uuid`                  | required                  | The tournament.               |
| `stage`         | `winner_reminder_stage` | required                  | `first` or `second` reminder. |
| `sent_at`       | `timestamptz`           | required, default `now()` | When it was recorded/sent.    |

Constraints on `winner_reminders`:

- Primary key: `(tournament_id, stage)`
- Foreign key `tournament_id` → `tournaments(id)`, on delete cascade

## Operations

### audit_logs

Trigger-based audit trail of regulated tables (PDPA): full before/after row snapshots.

| column            | data_type      | required / optional           | usage / purpose                                   |
| ----------------- | -------------- | ----------------------------- | ------------------------------------------------- |
| `id`              | `bigint`       | generated (identity)          | Log id.                                           |
| `table_name`      | `varchar(50)`  | required                      | Audited table.                                    |
| `record_id`       | `text`         | required                      | Primary key of the changed row, as text.          |
| `action`          | `audit_action` | required                      | `INSERT`, `UPDATE` or `DELETE`.                   |
| `changed_by`      | `uuid`         | optional                      | Who made the change.                              |
| `organization_id` | `uuid`         | optional                      | Organization the row belongs to, for RLS scoping. |
| `context`         | `varchar(100)` | required, default `'trigger'` | What made the change (default `trigger`).         |
| `old_data`        | `jsonb`        | optional                      | Row before the change.                            |
| `new_data`        | `jsonb`        | optional                      | Row after the change.                             |
| `created_at`      | `timestamptz`  | required, default `now()`     | When it happened.                                 |

Constraints on `audit_logs`:

- Primary key: `(id)`
- Foreign key `changed_by` → `users(id)`, on delete set null
- Foreign key `organization_id` → `organizations(id)`, on delete set null

### bug_reports

In-app bug reports (#616): the private half of a public GitHub issue, saved before GitHub is called.

| column                | data_type     | required / optional                   | usage / purpose                                           |
| --------------------- | ------------- | ------------------------------------- | --------------------------------------------------------- |
| `id`                  | `uuid`        | required, default `gen_random_uuid()` | Report id.                                                |
| `user_id`             | `uuid`        | optional                              | Reporter; NULL when signed out or after account deletion. |
| `description`         | `text`        | required                              | What happened.                                            |
| `details`             | `text`        | optional                              | Steps or extra details.                                   |
| `github_issue_number` | `integer`     | optional                              | GitHub issue number once filed.                           |
| `filed_at`            | `timestamptz` | optional                              | When the issue was filed.                                 |
| `filing_error`        | `text`        | optional                              | Why filing failed (support files it by hand).             |
| `created_at`          | `timestamptz` | required, default `now()`             | When the report was sent.                                 |
| `path`                | `text`        | optional                              | Page the report was sent from.                            |
| `viewport`            | `text`        | optional                              | Browser viewport size.                                    |
| `user_agent`          | `text`        | optional                              | Browser user agent.                                       |
| `app_version`         | `text`        | optional                              | App version.                                              |
| `sentry_event_id`     | `text`        | optional                              | Linked Sentry event.                                      |

Constraints on `bug_reports`:

- Primary key: `(id)`
- Foreign key `user_id` → `users(id)`, on delete set null
- `chk_bug_report_description`: `description ~ '[^[:space:]]'`
- `chk_bug_report_filed`: `(github_issue_number IS NULL) = (filed_at IS NULL)`
- `chk_bug_report_filing_error`: `(filing_error IS NULL) OR (github_issue_number IS NULL)`

## Views

| view                        | purpose                                                                                                                                                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tournament_payout_summary` | Per tournament and organizing organization, computed from `payments`: registrations, refunds, chargebacks, platform fee, net revenue, `net_payout_cents` (what the organizer is still owed; negative after a chargeback on a paid-out tournament) and `prize_pool_balance_cents`. |
| `current_fide_ratings`      | The latest month of `fide_ratings` per FIDE id.                                                                                                                                                                                                                                   |
| `current_mcf_ratings`       | The latest month of `mcf_ratings` per MCF id.                                                                                                                                                                                                                                     |

## Enum types

| type                                | values                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `account_claim_status`              | `pending`, `accepted`, `cancelled`                                                                                        |
| `app_locale`                        | `en`, `ms`                                                                                                                |
| `approval_status`                   | `pending`, `approved`, `rejected`                                                                                         |
| `audit_action`                      | `INSERT`, `UPDATE`, `DELETE`                                                                                              |
| `bank_account_status`               | `pending`, `verified`, `rejected`, `name_mismatch`                                                                        |
| `chargeback_status`                 | `open`, `reversed`, `lost`                                                                                                |
| `chess_title`                       | `GM`, `WGM`, `IM`, `WIM`, `FM`, `WFM`, `CM`, `WCM`                                                                        |
| `gender`                            | `male`, `female`                                                                                                          |
| `guardianship_age_out_stage`        | `upcoming`, `turned_18`, `ended`                                                                                          |
| `guardianship_authorisation_method` | `player_invite`, `guardian_attestation`                                                                                   |
| `guardianship_basis`                | `minor`, `authorised`                                                                                                     |
| `guardianship_relationship`         | `parent`, `legal_guardian`, `carer`, `coach`, `other`                                                                     |
| `guardianship_status`               | `active`, `revoked`, `claimed`                                                                                            |
| `invitation_status`                 | `pending`, `accepted`, `declined`, `revoked`                                                                              |
| `oku_status`                        | `none`, `pending`, `verified`, `rejected`                                                                                 |
| `org_application_event`             | `submitted`, `resubmitted`, `approved`, `rejected`                                                                        |
| `org_document_type`                 | `ssm`, `ros`, `authorization_letter`, `identity_document`, `other`                                                        |
| `org_entity_type`                   | `company`, `society`, `individual`                                                                                        |
| `pairing_system`                    | `swiss`, `round_robin`, `knockout`                                                                                        |
| `payment_status`                    | `pending`, `paid`, `failed`                                                                                               |
| `payment_type`                      | `registration`, `refund`, `organizer_payout`, `player_prize`, `prize_funding`, `adjustment`, `prize_return`, `chargeback` |
| `payout_kind`                       | `automatic`, `early`                                                                                                      |
| `payout_status`                     | `pending`, `processing`, `paid`, `failed`                                                                                 |
| `prize_payee_reason`                | `winner`, `guardian_of_minor`                                                                                             |
| `prize_return_reason`               | `tournament_cancelled`, `not_awarded`                                                                                     |
| `refund_reason`                     | `tournament_cancelled`, `tournament_rescheduled`, `chip_dashboard`                                                        |
| `registration_cancellation_reason`  | `checkout_superseded`, `payment_expired`, `rescheduled_refund`                                                            |
| `registration_fee_tier`             | `standard`, `early_bird`, `titled_players`, `rating_based`, `age_based`                                                   |
| `registration_status`               | `pending_payment`, `failed_payment`, `cancelled_payment`, `confirmed`, `withdrawn`                                        |
| `reschedule_choice`                 | `keep`, `refund`                                                                                                          |
| `role_scope`                        | `global`, `organization`                                                                                                  |
| `sensitive_data_category`           | `health`, `financial`                                                                                                     |
| `tournament_format_type`            | `classical`, `rapid`, `blitz`                                                                                             |
| `tournament_status`                 | `draft`, `pending_funding`, `published`, `cancelled`                                                                      |
| `winner_reminder_stage`             | `first`, `second`                                                                                                         |
# Review
- rename `player_profiles` to `players`
- move `users.avatar_path` to `players`
- column order for `users`: `id`, `email`, `email_canonical`, `locale`, `verified_at`, `terms_version`, `terms_accepted_at`, `created_at`, `updated_at`, `deleted_at`
- always use permissions for RBAC, not roles -> add this to memory
- rename `organization_memberships` to `organization_members`
- column for `organization_members`: `organization_id` (on delete cascade), `user_id` (on delete cascade), `role_id` (on delete restrict), `created_at`
