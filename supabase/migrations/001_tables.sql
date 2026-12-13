-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================
-- ROLES & PERMISSIONS (RBAC)
-- Data-driven roles instead of enums.
-- Scopes: 'global' (platform-wide), 'organization' (per-org)
-- =============================================
CREATE TYPE role_scope AS ENUM ('global', 'organization');

CREATE TABLE roles (
  id    integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  name  varchar(50) UNIQUE NOT NULL,
  scope role_scope NOT NULL
);

CREATE TABLE permissions (
  id   integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  key  varchar(50) UNIQUE NOT NULL
);

CREATE TABLE role_permissions (
  role_id       integer NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id integer NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

-- =============================================
-- USERS
-- Core user table linked to Supabase Auth through auth_user_id (below); the
-- id is our own and does not match auth.users.id.
-- The password itself is managed by Supabase Auth (auth.users.encrypted_password);
-- we never store our own copy. is_verified gates login until email is confirmed.
-- =============================================
-- auth_user_id is the ONLY link to Supabase Auth. Never compare auth.uid() to
-- users.id — resolve it through app_user_id() (003_functions_triggers.sql).
-- The indirection means users.id is stable for the life of the record: a player
-- row can exist before it has an auth account, and can later be adopted by one,
-- without rewriting the id across registrations/payments/refunds/audit_logs.
-- NULL = a record with no login: a managed dependent (account_type 'managed').
-- terms_version records WHICH Terms of Service the user agreed to, not merely
-- that they ticked a box. The version is written by the signup route from
-- src/lib/reference/legal.ts (TERMS_VERSION) via handle_new_user — never from the request
-- body, since a client-supplied version is not evidence of anything. NULL on
-- rows created outside signup (seeds, admin-created players, dependents).
--
-- account_type (#706): 'self' is an account its holder signs in to; 'managed'
-- is a dependent a guardian created (create_dependent), with no login of its
-- own. A managed account may have no email (a child often has none), and only a
-- managed account may leave it empty. When its holder claims it (#720) the same
-- UPDATE sets auth_user_id and flips it to 'self'.
--
-- email_canonical (#286): the mailbox email reaches (canonical_email(), 003),
-- kept by the set_email_canonical trigger and unique among active users
-- (idx_users_email_canonical_active, 002), so test+1@gmail.com and
-- t.e.s.t@gmail.com can't hold a second account. email keeps the address as
-- typed; it's what mail is sent to and what the user signs in with.
--
-- contact_email (#712): an optional address for an adult dependent, used for
-- notifications only. Not users.email on purpose: that is the sign-in identity
-- and unique per mailbox, so a guardian typing a dependent's address there
-- would stop that person from ever signing up with it.
CREATE TYPE account_type AS ENUM ('self', 'managed');

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id      uuid UNIQUE,
  email             varchar(255),  -- uniqueness enforced via partial index in 002_indexes.sql
  first_name        varchar(255) NOT NULL,
  last_name         varchar(255) NOT NULL,
  avatar_url        varchar(255),
  is_verified       boolean NOT NULL DEFAULT false,
  verified_at       timestamptz,
  terms_version     varchar(20),
  terms_accepted_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  email_canonical   varchar(255),
  account_type      account_type NOT NULL DEFAULT 'self',
  contact_email     varchar(255),
  -- A version with no timestamp (or the reverse) is a half-written acceptance
  -- and proves nothing. Both or neither.
  CONSTRAINT chk_terms_shape
    CHECK ((terms_version IS NULL) = (terms_accepted_at IS NULL)),
  CONSTRAINT chk_users_email_required
    CHECK (email IS NOT NULL OR account_type = 'managed'),
  CONSTRAINT chk_users_managed_has_no_login
    CHECK (account_type = 'self' OR auth_user_id IS NULL),
  CONSTRAINT chk_users_contact_email_managed_only
    CHECK (contact_email IS NULL OR account_type = 'managed')
);

-- Global roles (e.g. platform admin)
CREATE TABLE user_global_roles (
  user_id uuid NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  role_id integer NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);

-- =============================================
-- PLAYER PROFILES
-- Chess-specific info. All chess IDs optional.
-- =============================================
CREATE TYPE gender AS ENUM ('male', 'female');
CREATE TYPE chess_title AS ENUM ('GM', 'WGM', 'IM', 'WIM', 'FM', 'WFM', 'CM', 'WCM');
-- OKU (Orang Kurang Upaya / disabled) verification state. Admin-verified via an
-- uploaded card, never self-declared; 'verified' is what gates OKU fee tiers.
CREATE TYPE oku_status AS ENUM ('none', 'pending', 'verified', 'rejected');

CREATE TABLE player_profiles (
  user_id               uuid PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date_of_birth         date,
  gender                gender,
  nationality           varchar(100),
  fide_id               integer,
  -- fide_rating/title are fetched from ratings.fide.com when a fide_id is first
  -- saved and refreshed monthly. The *_synced_at / name-verification columns
  -- record when that last ran and whether the stored name matched the FIDE
  -- profile ("Last, First"); fide_name_verified NULL = not yet checked.
  fide_rating           jsonb,  -- {"standard": 1800, "rapid": 1750, "blitz": 1700}
  fide_rating_synced_at timestamptz,
  fide_name_verified    boolean,
  fide_verified_name    text,
  title                 chess_title,
  mcf_id                integer,
  national_rating       integer,
  -- No bank columns here: a player's prize destination lives in
  -- player_bank_accounts (below), which supersedes rather than updates so a
  -- CHIP Send verification can't go stale, and keeps the history a prize award
  -- needs to name the account it was actually sent to.
  -- OKU verification. The card is uploaded to the private oku-documents bucket
  -- (path in oku_document_path); a platform admin sets oku_status.
  oku_status            oku_status NOT NULL DEFAULT 'none',
  oku_document_path     text,
  oku_reviewed_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  oku_reviewed_at       timestamptz,
  oku_rejection_reason  text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- =============================================
-- GUARDIANSHIPS (#705)
-- A guardian (the parent of a minor) or a helper (a carer for an adult player,
-- for example a blind player) acting for another player. One row per guardian
-- and dependent. basis says why the guardian may act:
--   minor       a parent or legal guardian of someone under 18. Accepts the
--               Terms on the child's behalf. Ends at 18 (#721): from the
--               birthday the guardian can only view, and after a grace period
--               end_aged_out_minor_guardianships revokes the row.
--   authorised  an adult player authorised this helper (a helper invitation,
--               or the guardian's attestation). The player stays the party to
--               the Terms.
--   appointed   legally appointed for an adult who lacks capacity.
-- The basis is always chosen, never inferred (not from OKU status either).
-- authorisation_method records how an adult's guardianship was established, so
-- it is NULL exactly when the basis is minor. terms_version / terms_accepted_at
-- are the Terms the guardian accepted when the row was created.
--
-- 'claimed' (#720): the dependent took their record over, which ends the
-- guardian's access.
--
-- Both user references are ON DELETE RESTRICT: a dependent with payment
-- history must never disappear by cascade, and neither may the person who
-- acted for them. A guardian holds at most 10 active guardianships
-- (enforce_guardianship_limit, 003). Audited, and kept out of
-- audit_log_retention(): it is the evidence of who was allowed to act, and pay,
-- for whom.
-- =============================================
CREATE TYPE guardianship_relationship AS ENUM ('parent', 'legal_guardian', 'carer', 'coach', 'other');
CREATE TYPE guardianship_basis AS ENUM ('minor', 'authorised', 'appointed');
CREATE TYPE guardianship_status AS ENUM ('active', 'revoked', 'claimed');
CREATE TYPE guardianship_authorisation_method AS ENUM ('player_invite', 'guardian_attestation', 'document');

CREATE TABLE guardianships (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guardian_user_id      uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  dependent_user_id     uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  relationship          guardianship_relationship NOT NULL,
  basis                 guardianship_basis NOT NULL,
  status                guardianship_status NOT NULL DEFAULT 'active',
  terms_version         varchar(20) NOT NULL,
  terms_accepted_at     timestamptz NOT NULL,
  authorisation_method  guardianship_authorisation_method,
  created_at            timestamptz NOT NULL DEFAULT now(),
  revoked_at            timestamptz,

  CONSTRAINT uq_guardianship_pair UNIQUE (guardian_user_id, dependent_user_id),
  CONSTRAINT chk_guardianship_not_self
    CHECK (guardian_user_id <> dependent_user_id),
  -- Only a parent or legal guardian accepts the Terms for a child.
  CONSTRAINT chk_guardianship_minor_relationship
    CHECK (basis <> 'minor' OR relationship IN ('parent', 'legal_guardian')),
  -- A minor's guardian needs no authorisation; an adult's always records one.
  CONSTRAINT chk_guardianship_authorisation_for_basis
    CHECK ((basis = 'minor') = (authorisation_method IS NULL)),
  -- A revoked row says when, and nothing else carries a revoked_at.
  CONSTRAINT chk_guardianship_revoked_at
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT chk_guardianship_revoked_after_created
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

-- Which age-out notice (#721) went out for which minor guardianship, so the
-- daily job emails each stage once:
--   upcoming   the 18th birthday is within the notice window
--   turned_18  the birthday has passed; the grace period is running
--   ended      the grace period is over and the guardianship was revoked
-- Written by claim_guardianship_age_out_notices and
-- end_aged_out_minor_guardianships (003). Service role only.
CREATE TYPE guardianship_age_out_stage AS ENUM ('upcoming', 'turned_18', 'ended');

CREATE TABLE guardianship_age_out_notices (
  guardianship_id uuid NOT NULL REFERENCES guardianships(id) ON DELETE CASCADE,
  stage           guardianship_age_out_stage NOT NULL,
  sent_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guardianship_id, stage)
);

-- =============================================
-- ACCOUNT CLAIMS (#720)
-- A guardian hands a dependent's record over to its player. Claim first, never
-- merge afterwards: the guardian starts the handover while the player has no
-- account, the player gets a link, sets a password, and signup LINKS the
-- existing users row (link_claimed_account, 003) instead of creating a new one.
-- users.id never changes, so registrations, profile and history stay put.
--
-- One row per handover attempt. Only the SHA-256 of the emailed token is
-- stored (token_hash). 72-hour expiry, single use: accepting flips status to
-- 'accepted' and records the auth user it was bound to. At most one pending
-- claim per dependent (uq_account_claims_one_pending, 002); starting another
-- cancels the earlier one. email is the player's address, lower-cased; the
-- account it creates must reach that mailbox (canonical_email). Both user
-- references are ON DELETE RESTRICT, like guardianships.
--
-- RLS: the guardian who started a claim can read every column but token_hash,
-- which is what a signup presents to claim the record (004).
-- =============================================
CREATE TYPE account_claim_status AS ENUM ('pending', 'accepted', 'cancelled');

CREATE TABLE account_claims (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dependent_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  guardian_user_id  uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  email             varchar(255) NOT NULL,
  token_hash        char(64) NOT NULL UNIQUE,
  status            account_claim_status NOT NULL DEFAULT 'pending',
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  accepted_at       timestamptz,
  auth_user_id      uuid,
  cancelled_at      timestamptz,

  CONSTRAINT chk_account_claim_email_lower CHECK (email = lower(email)),
  CONSTRAINT chk_account_claim_not_self
    CHECK (guardian_user_id <> dependent_user_id),
  CONSTRAINT chk_account_claim_accepted
    CHECK ((status = 'accepted') = (accepted_at IS NOT NULL AND auth_user_id IS NOT NULL)),
  CONSTRAINT chk_account_claim_cancelled
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

-- =============================================
-- ORGANIZATIONS
-- Schools, chess clubs, or any organizing body.
-- =============================================
CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected');

-- What kind of legal entity is behind the organization. Decides which
-- verification documents the application must carry (enforced in
-- create_organization_application, 003_functions_triggers.sql):
--   company  -> SSM registration number + an 'ssm' document
--   society  -> ROS registration number + an 'ros' document
--   individual -> no registration number; an identity document or an
--                 authorization letter instead
CREATE TYPE org_entity_type AS ENUM ('company', 'society', 'individual');

CREATE TABLE organizations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  varchar(255) NOT NULL,
  description           text,
  avatar_url            varchar(255),
  links                 jsonb,  -- an array of OrgLink: [{"label": "...", "url": "https://..."}]
  email                 varchar(255),
  phone                 varchar(20),
  -- No bank columns here by design. The "Public can view approved organizations"
  -- SELECT policy (004_rls.sql) has no column restriction, so anything stored on
  -- this row is readable by anon through PostgREST. Payout bank details live in
  -- organization_bank_accounts, which is RLS-gated on bank_account.manage and
  -- superseded (not updated) on change so verification can't go stale.
  past_tournament_refs  text,
  -- Business identity (KYB). Set at application and NOT editable afterwards:
  -- changing either would invalidate the admin's approval, which IS the KYB
  -- decision. registration_number is the SSM/ROS number and is NULL for
  -- 'individual'. The supporting documents live in organization_documents.
  --
  -- Safe on this row despite the public SELECT policy, on the same reasoning as
  -- the agreement columns below: an entity type and a public registry number
  -- are matters of public record. The documents proving them are not, which is
  -- why they are in a private bucket and a separate RLS-gated table.
  entity_type           org_entity_type,
  registration_number   varchar(100),
  -- Which version of the Organizer Agreement this organization is bound by.
  -- Written server-side from src/lib/reference/legal.ts (ORGANIZER_AGREEMENT_VERSION) at
  -- application and on every re-acceptance; the request body never supplies it.
  --
  -- Bumping the constant is the re-acceptance mechanism: an organization whose
  -- version is older is shown a blocking panel, and the payout functions
  -- (queue_payout / request_early_payout, Phases 5-6) MUST refuse when this is
  -- not the current version, so a stale agreement stops money rather than
  -- failing silently.
  --
  -- Unlike bank details (see the note above), these three are safe on this row
  -- despite the column-unrestricted public SELECT policy in 004_rls.sql: a
  -- version string, a timestamp, and an opaque user id no more revealing than
  -- created_by / reviewed_by already are. This is not a precedent for anything
  -- that would actually leak.
  agreement_version     varchar(20),
  agreement_accepted_at timestamptz,
  agreement_accepted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approval_status       approval_status NOT NULL DEFAULT 'pending',
  reviewed_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at           timestamptz,
  rejection_reason      text,
  created_by            uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  -- Both or neither — a version with no timestamp is not an acceptance.
  CONSTRAINT chk_agreement_shape
    CHECK ((agreement_version IS NULL) = (agreement_accepted_at IS NULL))
);

-- =============================================
-- ORGANIZATION APPLICATION EVENTS (#582)
-- The history of an organizer application. A rejected application is amended
-- in place and resubmitted (resubmit_organization_application, 003), back to
-- 'pending', so the organizations row only holds the latest decision; this
-- table keeps every submission and verdict. Server-only.
-- =============================================
CREATE TYPE org_application_event AS ENUM ('submitted', 'resubmitted', 'approved', 'rejected');

CREATE TABLE organization_application_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event           org_application_event NOT NULL,
  reason          text,                    -- the rejection reason, on 'rejected'
  actor_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_application_event_reason CHECK (reason IS NULL OR event = 'rejected')
);

-- =============================================
-- ORGANIZATION REGISTERED NAMES (#374)
-- The legal name on the organization's SSM/ROS registration (or the
-- individual's own name), given at application. A bank account's holder name
-- as CHIP reports it is matched against this and the display name
-- (settle_bank_account_verification, 006); a mismatch holds the account for
-- review (bank_account_status 'name_mismatch'). Not on organizations, whose
-- public SELECT policy has no column restriction. Server-only.
-- =============================================
CREATE TABLE organization_registered_names (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  registered_name varchar(255) NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_registered_name_not_blank CHECK (btrim(registered_name) <> '')
);

-- =============================================
-- ORGANIZATION BANK ACCOUNTS
-- Where an organization's payouts are sent. A separate table rather than
-- columns on `organizations`, for three independent reasons:
--   1. The public SELECT policy on organizations has no column restriction, so
--      anything on that row is readable by anon through PostgREST.
--   2. Changing the details must force RE-VERIFICATION. That is a row
--      lifecycle (supersede the old row, insert a fresh 'pending' one), not a
--      column update — see set_organization_bank_account.
--   3. A payout must reference the account it was actually sent to, which
--      needs history. Superseded rows stay, with is_active = false.
--
-- The CHIP Send `reference` for registering this account is id::text. It is
-- deterministic, so a retried POST /send/bank_accounts returns the existing
-- record instead of creating a second recipient — hence no extra column.
-- chip_bank_account_id and the move to 'verified' or 'rejected' are written by
-- settle_bank_account_verification (#519), once CHIP Send has checked the account.
-- =============================================
-- name_mismatch (#374): CHIP Send verified the account, but the holder name the
-- bank returned (bank_holder_name) doesn't match who the money is for. Not
-- payable until an admin confirms it (review_bank_account_name, 006), which
-- leaves who decided and why in name_reviewed_by / _at / _note.
CREATE TYPE bank_account_status AS ENUM ('pending', 'verified', 'rejected', 'name_mismatch');

CREATE TABLE organization_bank_accounts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  bank_name            varchar(100) NOT NULL,  -- display name, derived server-side from bank_code
  bank_code            varchar(11)  NOT NULL,  -- SWIFT/BIC, e.g. MBBEMYKL
  account_holder       varchar(255) NOT NULL,
  account_number       varchar(50)  NOT NULL,  -- digits only, normalized on write
  status               bank_account_status NOT NULL DEFAULT 'pending',
  chip_bank_account_id bigint,                 -- CHIP /send/bank_accounts id
  verified_at          timestamptz,
  rejection_reason     text,
  is_active            boolean NOT NULL DEFAULT true,
  created_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  bank_holder_name     varchar(255),           -- the holder name CHIP Send returned
  name_reviewed_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  name_reviewed_at     timestamptz,
  name_review_note     text,
  CONSTRAINT chk_bank_account_number_digits CHECK (account_number ~ '^[0-9]{5,20}$'),
  CONSTRAINT chk_bank_code_format  CHECK (bank_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'),
  CONSTRAINT chk_bank_verified_at  CHECK (verified_at IS NULL OR status = 'verified'),
  CONSTRAINT chk_bank_name_review_shape
    CHECK ((name_reviewed_at IS NULL) = (name_review_note IS NULL))
);

-- =============================================
-- PLAYER BANK ACCOUNTS
-- Where a player's prize money is sent when the platform distributes a prize
-- pool (#523). The organization table above, for a person: the same columns,
-- the same supersede-don't-update lifecycle (set_player_bank_account), the same
-- CHIP Send registration (src/services/payouts/bank-account.ts) and the same
-- verdict function (settle_bank_account_verification). The CHIP `reference` is
-- id::text, as there.
--
-- Unlike an organization's account, a player's is NOT registered with CHIP when
-- it is saved: most players never win a platform-distributed prize, and each
-- registration is a verification CHIP charges for. It is registered once the
-- player has an approved prize award waiting on it.
--
-- redacted_at: when the player withdrew their financial-data consent (#451)
-- and this row had to outlive it because a prize award names it. The account
-- number is then cut down to '****' plus its last 4 digits; the bank and the
-- holder stay, as the record of where prize money went. Rows no award names
-- are deleted outright instead (set_player_bank_account).
--
-- entered_by (#718): who saved these details when it was not the player, a
-- helper acting under the financial consent they recorded for an adult player.
-- The holder name of such a row is checked against the player's name, never
-- the typed holder. A minor dependent has no row: their prizes go to a
-- guardian's account (prize_payees, 006).
-- =============================================
CREATE TABLE player_bank_accounts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bank_name            varchar(100) NOT NULL,  -- display name, derived server-side from bank_code
  bank_code            varchar(11)  NOT NULL,  -- SWIFT/BIC, e.g. MBBEMYKL
  account_holder       varchar(255) NOT NULL,
  account_number       varchar(50)  NOT NULL,  -- digits only, normalized on write
  status               bank_account_status NOT NULL DEFAULT 'pending',
  chip_bank_account_id bigint,                 -- CHIP /send/bank_accounts id
  verified_at          timestamptz,
  rejection_reason     text,
  is_active            boolean NOT NULL DEFAULT true,
  redacted_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  bank_holder_name     varchar(255),           -- the holder name CHIP Send returned
  name_reviewed_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  name_reviewed_at     timestamptz,
  name_review_note     text,
  entered_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Full digits while live; only the masked form, and never active, once
  -- redacted.
  CONSTRAINT chk_player_bank_account_number_digits CHECK (
    CASE WHEN redacted_at IS NULL
      THEN account_number ~ '^[0-9]{5,20}$'
      ELSE account_number ~ '^\*{4}[0-9]{4}$' AND NOT is_active
    END
  ),
  CONSTRAINT chk_player_bank_code_format  CHECK (bank_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'),
  CONSTRAINT chk_player_bank_verified_at  CHECK (verified_at IS NULL OR status = 'verified'),
  CONSTRAINT chk_player_bank_name_review_shape
    CHECK ((name_reviewed_at IS NULL) = (name_review_note IS NULL)),
  CONSTRAINT chk_player_bank_account_entered_by_other
    CHECK (entered_by IS DISTINCT FROM user_id)
);

COMMENT ON COLUMN player_bank_accounts.entered_by IS
  'Who saved these details when it was not the player: their guardian or helper. NULL means the player saved them. The holder name of such a row is checked against the player''s name.';

-- =============================================
-- SENSITIVE DATA CONSENTS (#451)
-- Separate, explicit consent for the two kinds of data that need more than
-- the Terms of Service: health data (an OKU card and the disability status it
-- proves) and financial data (a player's bank details). Accepting the Terms at
-- signup is not consent to either. Each is asked for on its own, at the moment
-- the data is collected, and recorded here.
--
-- An append-only log, not a pair of columns: every grant and every withdrawal
-- is its own row, so "what had this person agreed to on date X, and to which
-- wording?" can be answered after the fact. A user's current position for a
-- category is their newest row (highest id; created_at can tie inside one
-- transaction). No row at all means never asked.
--
-- version is the wording the user was shown, written server-side from
-- src/lib/reference/legal.ts and never from the request body. A withdrawal
-- carries none: it withdraws whatever was granted.
--
-- granted_by / on_behalf_basis (#717): a guardian or helper may record consent
-- for the player they act for. The row is still the player's (user_id); it
-- names who recorded it and the guardianship basis they acted under, which
-- decides the wording agreed to.
--
-- Written only by record_sensitive_data_consent (003); clients cannot write
-- (004) and no one can UPDATE a row (guard_consent_immutable, 003).
-- =============================================
CREATE TYPE sensitive_data_category AS ENUM ('health', 'financial');

CREATE TABLE sensitive_data_consents (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category   sensitive_data_category NOT NULL,
  granted    boolean NOT NULL,
  version    varchar(20),
  created_at timestamptz NOT NULL DEFAULT now(),
  granted_by      uuid REFERENCES users(id),
  on_behalf_basis guardianship_basis,
  -- A grant names the wording agreed to; a withdrawal names none.
  CONSTRAINT chk_consent_version CHECK (granted = (version IS NOT NULL)),
  CONSTRAINT chk_consent_on_behalf
    CHECK ((granted_by IS NULL) = (on_behalf_basis IS NULL)),
  CONSTRAINT chk_consent_granted_by_not_subject
    CHECK (granted_by IS DISTINCT FROM user_id)
);

COMMENT ON COLUMN sensitive_data_consents.granted_by IS
  'Who recorded this row when it was not the data subject (user_id): their guardian or helper. NULL means the player recorded it themselves.';

COMMENT ON COLUMN sensitive_data_consents.on_behalf_basis IS
  'The guardianship basis granted_by acted under, which names the wording agreed to. Set exactly when granted_by is.';

-- =============================================
-- ORGANIZATION DOCUMENTS (KYB)
-- Business-verification uploads: SSM/ROS extracts, authorization letters,
-- identity documents. The files themselves live in the private
-- organization-documents bucket (005_bucket_policies.sql); this table holds
-- only the paths.
--
-- Deliberately NO per-document status column. The admin's approve/reject of the
-- application IS the KYB decision, and organizations.approval_status /
-- rejection_reason already carry it. A second review state machine would be two
-- sources of truth for one human judgement.
-- =============================================
CREATE TYPE org_document_type AS ENUM ('ssm', 'ros', 'authorization_letter', 'identity_document', 'other');

CREATE TABLE organization_documents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  doc_type          org_document_type NOT NULL,
  storage_path      text NOT NULL,
  original_filename varchar(255),
  uploaded_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- =============================================
-- ORGANIZATION MEMBERSHIPS
-- Links users to organizations with data-driven roles.
-- =============================================
CREATE TABLE organization_memberships (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id         integer NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  joined_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

-- =============================================
-- ORGANIZATION INVITATIONS
-- An offer of a membership, made to an email address. Nothing is granted until
-- the person signed in with that address accepts (accept_organization_invitation),
-- which inserts the organization_memberships row. They may decline instead, and
-- an inviter may revoke it while it is pending.
--
-- Expiry is not a stored status: a pending invitation whose expires_at has
-- passed is expired, and every function refuses it from that instant, so no job
-- has to run for it to take effect. Inviting the same address again while one
-- is pending (expired or not) refreshes that row: a new token, a new role and a
-- new expires_at. At most one pending invitation per organization and address
-- (uq_org_invitations_pending in 002).
--
-- The token itself is only ever in the email; token_hash is its SHA-256 (hex).
-- =============================================
CREATE TYPE invitation_status AS ENUM ('pending', 'accepted', 'declined', 'revoked');

CREATE TABLE organization_invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           varchar(255) NOT NULL,
  role_id         integer NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  token_hash      char(64) NOT NULL UNIQUE,
  status          invitation_status NOT NULL DEFAULT 'pending',
  invited_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  responded_at    timestamptz,
  responded_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Stored lowercased. users.email keeps the address as typed, so matching
  -- goes through canonical_email() on both sides.
  CONSTRAINT chk_invitation_email_lower CHECK (email = lower(email)),
  -- Pending exactly while nobody has answered it.
  CONSTRAINT chk_invitation_responded CHECK ((status = 'pending') = (responded_at IS NULL))
);

-- =============================================
-- HELPER INVITATIONS (#719)
-- A player who already has an account (for example a blind player who signed
-- up with a screen reader) invites a carer to help. Accepting creates a
-- guardianship over the player's own account: basis 'authorised',
-- authorisation_method 'player_invite'. The player keeps their login, and the
-- invitation is the consent record. A second, managed record for them would
-- split one person into two identities, so this is the only way in.
--
-- Only the SHA-256 of the emailed token is stored, as for organization
-- invitations. 72-hour expiry (from creation or the last resend), single use.
-- email is lower-cased; the helper must be signed in with an account reaching
-- the same mailbox (canonical_email). Not 'legal_guardian': that relationship
-- is only for a minor's guardianship (basis 'minor'). One pending invitation per player
-- and address (idx_helper_invitations_pending, 002). player_user_id is
-- ON DELETE RESTRICT like guardianships: the evidence of who authorised whom.
-- =============================================
CREATE TABLE helper_invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_user_id  uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  email           varchar(255) NOT NULL,
  relationship    guardianship_relationship NOT NULL,
  token_hash      char(64) NOT NULL UNIQUE,
  status          invitation_status NOT NULL DEFAULT 'pending',
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  responded_at    timestamptz,
  responded_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  guardianship_id uuid REFERENCES guardianships(id) ON DELETE RESTRICT,

  CONSTRAINT chk_helper_invitation_email_lower CHECK (email = lower(email)),
  CONSTRAINT chk_helper_invitation_relationship
    CHECK (relationship <> 'legal_guardian'),
  CONSTRAINT chk_helper_invitation_responded
    CHECK ((status = 'pending') = (responded_at IS NULL)),
  CONSTRAINT chk_helper_invitation_accepted_links_guardianship
    CHECK ((status = 'accepted') = (guardianship_id IS NOT NULL))
);

-- =============================================
-- TOURNAMENTS
-- The main event, created by approved organizers.
-- =============================================
-- pending_funding (#523): a tournament whose prizes the platform distributes
-- (prizes.distribution = 'platform') is published into this state, NOT into
-- 'published'. It has its slug and its sponsors have their payment links, but
-- it is invisible to the public and nobody can register until the prize pool
-- is fully funded; release_funded_tournament (006) then moves it to
-- 'published'. A tournament whose organizer pays the winners goes straight to
-- 'published'.
CREATE TYPE tournament_status AS ENUM ('draft', 'pending_funding', 'published', 'cancelled');

CREATE TABLE tournaments (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id             uuid REFERENCES organizations(id) ON DELETE SET NULL,
  name                        varchar(255) NOT NULL,
  slug                        varchar(255), -- public URL identity; assigned at publish (NULL for drafts). Unique index in 002_indexes.sql.
  description                 text,
  venue_name                  varchar(255) NOT NULL,
  venue_state                 varchar(50) NOT NULL,
  venue_address               text NOT NULL,
  -- ISO 3166-1 alpha-2 of the venue. Deliberately separate from `timezone`
  -- below: the country decides which payout rails and currency a tournament's
  -- money moves on, the timezone decides how its dates read. A country can span
  -- several zones, so neither derives from the other.
  -- The set an organizer may pick from is enforced in the app
  -- (SUPPORTED_COUNTRIES in src/lib/tournaments/venues.ts), which also owns venue_state.
  venue_country               varchar(2)  NOT NULL DEFAULT 'MY',
  -- IANA timezone of the venue: a tournament's times belong to where it is played, not to whoever is reading them.
  -- start_date/end_date are calendar dates in this zone, timestamptz columns are instants displayed in it,
  -- and ongoing/upcoming/past is judged against "now" here.
  -- The set an organizer may pick from is enforced in the app (VENUE_TIME_ZONES in src/lib/tournaments/datetime.ts).
  timezone                    varchar(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
  start_date                  date NOT NULL,
  end_date                    date NOT NULL,
  registration_deadline       timestamptz NOT NULL,
  format                      jsonb NOT NULL, -- {"type": "classical", "rounds": 9, "system": "swiss"}
  time_control                jsonb NOT NULL, -- {"base_minutes": 90,"delay_seconds": 0,"increment_seconds": 30}
  is_fide_rated               boolean NOT NULL DEFAULT false,
  is_mcf_rated                boolean NOT NULL DEFAULT false,
  entry_fees                  jsonb NOT NULL, -- {"standard": {"amount_cents": 4000},"additional": [{"type": "early_bird","valid_until": "2026-02-19T00:00:00+00:00","valid_for":20,"amount_cents": 3200},{"type": "age_based","age_max": 12,"age_min": 0,"amount_cents": 2400}]}
  -- Canonical shape is PrizesJson in src/lib/tournaments/prize-funding.ts. Two lists:
  -- `categories` are placed (1st/2nd/3rd) and hold `entries`; `special` prizes
  -- are flat, one name and one amount, with the eligibility rule carried in the
  -- name. `distribution` is who hands the money over — "organizer" (default) or
  -- "platform".
  -- Every category or special prize carrying money must declare `funding`:
  -- entry fees never fund prizes, so there is no "entry_fees" funding source and
  -- publish validation refuses money with no external source named. An empty
  -- category is a structural placeholder and is exempt.
  -- {"categories": [{"name": "Open","funding": {"source": "sponsor","funder_name": "Maybank Foundation"},"entries": [{"place": "1st","amount_cents": 80000},{"place": "2nd","amount_cents": 48000},{"place": "3rd","amount_cents": 32000}]}],"special": [{"name": "Best Under-1500","funding": {"source": "grant","funder_name": "Ministry of Youth and Sports"},"amount_cents": 20000}],"distribution": "organizer"}
  prizes                      jsonb,
  restrictions                jsonb,          -- {"age": {"max": 18}} or {"gender": "female"}
  max_participants            integer NOT NULL,
  commission_rate             smallint NOT NULL DEFAULT 8,  -- MCT's commission (%), taken from the organizer's revenue; players pay the entry fee alone (#851)
  status                      tournament_status NOT NULL DEFAULT 'draft',
  published_by                uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at                timestamptz,
  registration_closed_at      timestamptz,                        -- effective registration close time. NULL for drafts; defaults to registration_deadline at publish; moved earlier (to now()) when the organizer closes registration early. Never exceeds registration_deadline. Early close is irreversible.
  -- Another approved organization nominated to receive this tournament's payout,
  -- reusing its KYB, verified bank account and signed agreement rather than a
  -- second vetting pipeline. A nomination redirects nothing until the beneficiary
  -- accepts it (accepted_at set by accept_payout_nomination); the beneficiary may
  -- instead decline it (decline_payout_nomination). Both columns are money
  -- fields, frozen at the first paid registration, and only ever written by the
  -- nomination functions in 003_functions_triggers.sql.
  beneficiary_organization_id uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  beneficiary_accepted_at     timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_dates_order
    CHECK (end_date >= start_date),
  CONSTRAINT chk_registration_deadline
    CHECK (registration_deadline <= start_date::timestamptz),
  CONSTRAINT chk_commission_rate
    CHECK (commission_rate BETWEEN 0 AND 10),
  CONSTRAINT chk_published_at
    CHECK (published_at IS NULL OR (published_at <= registration_deadline AND published_at <= start_date::timestamptz)),
  -- The effective close time can never be after the deadline. Sync-on-edit
  -- (application code) keeps this true when the deadline moves.
  CONSTRAINT chk_registration_closed_at
    CHECK (
      registration_closed_at IS NULL
      OR registration_closed_at <= registration_deadline
    ),
  CONSTRAINT chk_beneficiary_not_self
    CHECK (beneficiary_organization_id IS NULL OR beneficiary_organization_id <> organization_id),
  -- One-directional on purpose: nominated-but-not-accepted is a real state (the
  -- pending nomination), while an acceptance with no nominee means nothing.
  CONSTRAINT chk_beneficiary_shape
    CHECK (beneficiary_accepted_at IS NULL OR beneficiary_organization_id IS NOT NULL)
);

-- =============================================
-- TOURNAMENT CANCELLATION REQUESTS
-- Approval workflow for cancelling a PUBLISHED tournament.
-- An organizer files a request; the tournament stays 'published' until a
-- platform admin approves it, at which point review_tournament_cancellation()
-- flips tournaments.status to 'cancelled' and queues a pending refund per
-- confirmed player (settled via settle_refund). Reuses the shared approval_status enum.
-- =============================================
CREATE TABLE tournament_cancellation_requests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id         uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  requested_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  reason                text NOT NULL,                          -- organizer's reason for cancelling
  status                approval_status NOT NULL DEFAULT 'pending',
  reviewed_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at           timestamptz,
  rejection_reason      text,                                   -- admin's reason when the request is rejected
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_cancellation_reviewed_at
    CHECK (reviewed_at IS NULL OR reviewed_at >= created_at)
);

-- =============================================
-- REGISTRATIONS
-- A player's registration for a tournament.
-- =============================================
CREATE TYPE registration_status AS ENUM ('pending_payment', 'failed_payment', 'cancelled_payment', 'confirmed', 'forfeited');
-- pending_payment: just registered, awaiting payment
-- failed_payment: payment attempted but failed (e.g. card declined, or user cancelled on CHIP)
-- cancelled_payment: system-cancelled when the payment window (hold) expired without payment
-- confirmed: payment successful and registration confirmed
-- forfeited: reserved — player confirmed (paid) but later forfeited (no refund); not set by any code yet

CREATE TABLE registrations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid REFERENCES users(id)                ON DELETE SET NULL,
  tournament_id         uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  fee_tier              varchar(50) NOT NULL,                -- tier of the CURRENT attempt; overwritten on retry. History is payments.fee_tier
  status                registration_status NOT NULL DEFAULT 'pending_payment',
  registered_at         timestamptz NOT NULL DEFAULT now(), -- imply when player initiates registration (payment could be pending)
  confirmed_at          timestamptz,                        -- when payment is confirmed and registration is finalized
  cancelled_at          timestamptz,                        -- when the system cancels the registration due to timeout or player cancels (before payment) or forfeiture (after payment)
  cancellation_reason   text,
  -- Who made the registration when it wasn't the participant: their guardian
  -- or helper (#705). NULL means the player registered themselves.
  registered_by         uuid REFERENCES users(id)                ON DELETE SET NULL,
  UNIQUE (user_id, tournament_id),

  CONSTRAINT chk_confirmed_at
    CHECK (confirmed_at IS NULL OR confirmed_at >= registered_at),
  CONSTRAINT chk_cancelled_at
    CHECK (cancelled_at IS NULL OR cancelled_at >= registered_at),
  -- A cancelled registration always says when, and nothing else carries a
  -- cancelled_at. So every path that cancels must stamp it, and every path that
  -- revives a row (a late `paid`, a new attempt) must clear it. failed_payment
  -- is left out on purpose: it is retryable, not cancelled. If that changes,
  -- change this constraint rather than working around it.
  CONSTRAINT chk_cancelled_fields_consistent
    CHECK ((status IN ('cancelled_payment', 'forfeited')) = (cancelled_at IS NOT NULL))
);

-- =============================================
-- PAYMENTS
-- Generic ledger for all money movements. For a registration (#851):
-- gross = the entry fee (what the player pays)
-- platform_fee = floor(entry fee * commission_rate / 100), MCT's commission
-- net = gross - platform_fee (what the organizer nets)
-- =============================================
-- prize_funding: sponsor money paid IN for a prize pool. Ring-fenced: it never
-- touches an organizer's revenue, see tournament_payout_summary below.
CREATE TYPE payment_type AS ENUM ('registration', 'refund', 'organizer_payout', 'player_prize', 'prize_funding', 'adjustment');
CREATE TYPE payment_status AS ENUM ('pending', 'paid', 'failed');

-- CHECKOUT ATTEMPTS (#506)
-- One row per CHIP purchase, covering one or more registrations in a single
-- tournament: who pays, the total, the CHIP purchase id and link, and the
-- attempt's status (pending -> paid | failed, superseded on a retry, rescued by
-- a late paid). Each registration's line item is a payments row pointing here
-- through checkout_attempt_id. One purchase never pays two organisers, so
-- tournament_payout_summary, refunds and registrations.current_payment_id stay
-- per registration.
CREATE TABLE checkout_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id     uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  payer_user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  status            payment_status NOT NULL DEFAULT 'pending',
  total_gross_cents integer NOT NULL CHECK (total_gross_cents >= 0),
  currency          varchar(3) NOT NULL DEFAULT 'MYR',
  chip_purchase_id  varchar(255),
  checkout_url      text,
  payment_method    varchar(50),
  due_at            timestamptz NOT NULL,
  paid_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE checkout_attempts IS
  'One CHIP purchase for one or more registrations in a single tournament (#506). Line items are the payments rows with this checkout_attempt_id.';
COMMENT ON COLUMN checkout_attempts.payer_user_id IS
  'Who started this attempt and whose money it is. Same person as payments.user_id on every line item.';

CREATE TABLE payments (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type                        payment_type NOT NULL,
  tournament_id               uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  registration_id             uuid REFERENCES registrations(id)        ON DELETE RESTRICT,                          -- for registration/refund types
  checkout_attempt_id         uuid REFERENCES checkout_attempts(id)    ON DELETE RESTRICT,                          -- registration rows only: the purchase this line item belongs to
  user_id                     uuid REFERENCES users(id)                ON DELETE SET NULL,                          -- player paying or receiving prize/refund
  -- ALWAYS the ORGANIZING org, on every row, even when a payout goes to a
  -- beneficiary. tournament_payout_summary groups by (tournament_id,
  -- organization_id), so a ledger row carrying a beneficiary's id would form its
  -- own group and the organizing org's net_payout_cents would never drain. Who
  -- actually received the money lives on payouts.recipient_organization_id.
  organization_id             uuid REFERENCES organizations(id)        ON DELETE SET NULL,
  gross_amount_cents          integer NOT NULL,                   -- what the payer actually paid
  platform_fee_cents          integer NOT NULL DEFAULT 0,         -- MCT's commission, borne by the organizer
  net_amount_cents            integer NOT NULL,                   -- what the recipient nets. net_amount = gross_amount - platform_fee
  -- The fee tier this attempt was priced at, so the ledger records why it
  -- charged what it did. registrations.fee_tier is the tier of the CURRENT
  -- attempt only and changes on a retry (a corrected DOB, an OKU verification
  -- landing between attempts); this is the tier AS CHARGED, and never changes.
  -- Count tiers from here, not from registrations. NULL on non-registration
  -- rows.
  fee_tier                    varchar(50),
  currency                   varchar(3) NOT NULL DEFAULT 'MYR',
  payment_method              varchar(50),
  chip_transaction_id         varchar(255),
  checkout_url                text,                               -- CHIP checkout link, reused while the attempt is live
  status                      payment_status NOT NULL DEFAULT 'pending',
  paid_at                     timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),

  -- A registration line item always belongs to an attempt, and its purchase id
  -- and link live on that attempt only. Other types (refunds, payouts, prize
  -- money) carry their own chip_transaction_id.
  CONSTRAINT chk_registration_payment_attempt
    CHECK ((type = 'registration') = (checkout_attempt_id IS NOT NULL)),
  CONSTRAINT chk_registration_purchase_on_attempt
    CHECK (type <> 'registration' OR (chip_transaction_id IS NULL AND checkout_url IS NULL))
);

COMMENT ON COLUMN payments.user_id IS
  'The payer: whose money this row moves. For a registration payment this can differ from registrations.user_id, which is the participant (#708). A refund row copies it from the payment it refunds.';

-- A registration's active payment attempt. payments is an append-only ledger
-- (one row per attempt); this points at the live one. Added after the payments
-- table because the registrations→payments FK is circular. ON DELETE SET NULL:
-- the pointer simply clears if its payment is ever removed (payments aren't
-- deleted in practice; never cascade-delete the registration). Settlement only
-- terminalizes the registration for its current attempt — see
-- 006_payment_functions.sql.
ALTER TABLE registrations
  ADD COLUMN current_payment_id uuid REFERENCES payments(id) ON DELETE SET NULL;

-- =============================================
-- REFUNDS
-- Approval workflow for refund requests.
-- When processed, a payment record of type 'refund' is created.
-- =============================================
CREATE TYPE refund_status AS ENUM ('pending', 'approved', 'rejected');

CREATE TABLE refunds (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id       uuid NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
  refund_amount_cents   integer NOT NULL,
  reason                text NOT NULL,
  status                refund_status NOT NULL DEFAULT 'pending',
  requested_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at          timestamptz NOT NULL DEFAULT now(),
  reviewed_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at           timestamptz,
  chip_refund_id        varchar(255),
  processed_at          timestamptz,
  -- When CHIP first reported this refund failed. Set once by settle_refund and
  -- kept after a later successful retry, as history; processed_at is what says
  -- the money went back. Gates the one "refund failed" email (#512).
  failed_at             timestamptz,
  -- When the app last asked CHIP for this refund (claim_refund_fire, #497). A
  -- refund awaiting its payment.refunded webhook is `pending` too, so this is
  -- what tells "fired a moment ago" apart from "stuck": only one not fired
  -- recently (or that failed since it was fired) may be fired again.
  last_fired_at         timestamptz,

  CONSTRAINT chk_reviewed_at
    CHECK (reviewed_at IS NULL OR reviewed_at >= requested_at)
);

-- =============================================
-- PAYOUTS
-- Money OUT to an organization via CHIP Send. One row per attempt; the paid
-- transfer itself is the type='organizer_payout' ledger row in payments, which
-- is what drains tournament_payout_summary.net_payout_cents.
--
-- The CHIP Send `reference` is id::text (36 chars, inside the 1-40 limit). The PK
-- IS the idempotency key, hence no extra column: a retried POST with the same
-- reference returns the existing instruction instead of paying twice.
--
-- A failed payout is TERMINAL and a retry is a NEW row, linked from the failed one
-- via superseded_by. See the header of settle_payout (006_payment_functions.sql)
-- for why this differs from refunds.
-- =============================================
CREATE TYPE payout_kind   AS ENUM ('automatic', 'early');
CREATE TYPE payout_status AS ENUM ('pending', 'processing', 'paid', 'failed');

CREATE TABLE payouts (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id             uuid NOT NULL REFERENCES tournaments(id)   ON DELETE RESTRICT,
  organization_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,  -- the ORGANIZING org, always; see payments.organization_id
  recipient_organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,  -- the organizing org, or its accepted beneficiary
  bank_account_id           uuid REFERENCES organization_bank_accounts(id) ON DELETE RESTRICT,
  kind                      payout_kind   NOT NULL,
  request_seq               smallint,     -- 1..2, early only; carries the "max 2" cap
  superseded_by             uuid REFERENCES payouts(id) ON DELETE SET NULL,
  amount_cents              integer NOT NULL,  -- what may be sent; reserved by available_payout_cents while in flight
  settled_amount_cents      integer,           -- what CHIP says actually left
  approval                  approval_status NOT NULL DEFAULT 'pending',
  status                    payout_status   NOT NULL DEFAULT 'pending',
  reason                    text,
  requested_by              uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at              timestamptz NOT NULL DEFAULT now(),
  reviewed_by               uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at               timestamptz,
  rejection_reason          text,
  chip_send_instruction_id  bigint,
  chip_send_limit_id        bigint,
  chip_receipt_url          text,
  failure_reason            text,
  payment_id                uuid REFERENCES payments(id) ON DELETE RESTRICT,
  processed_at              timestamptz,  -- set once by settle_payout; the idempotency marker
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_payout_amount_positive  CHECK (amount_cents > 0),
  CONSTRAINT chk_payout_reviewed_at      CHECK (reviewed_at IS NULL OR reviewed_at >= requested_at),
  CONSTRAINT chk_payout_early_shape      CHECK (kind <> 'early' OR (reason IS NOT NULL AND request_seq BETWEEN 1 AND 2)),
  CONSTRAINT chk_payout_auto_shape       CHECK (kind <> 'automatic' OR (approval = 'approved' AND request_seq IS NULL)),
  CONSTRAINT chk_payout_paid_shape       CHECK (status <> 'paid' OR (payment_id IS NOT NULL AND settled_amount_cents IS NOT NULL))
);

-- =============================================
-- PRIZE FUNDER CONTACTS
-- Where each funder's payment link is sent (#523). One row per funder a
-- platform-distributed tournament's prizes name, matched on the funder name
-- (case- and space-insensitive). Written whole by set_prize_funder_contacts.
--
-- Deliberately NOT inside tournaments.prizes: that document is readable by
-- anyone once the tournament is listed (the "Public can view published
-- tournaments" policy), and a sponsor's email address is not public.
-- =============================================
CREATE TABLE prize_funder_contacts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  funder_name   varchar(255) NOT NULL,
  funder_email  varchar(255) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_prize_funder_contact_name CHECK (btrim(funder_name) <> ''),
  CONSTRAINT chk_prize_funder_contact_email CHECK (funder_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
);

-- =============================================
-- PRIZE FUNDINGS
-- Money IN for a platform-distributed prize pool (#523), only for tournaments
-- whose prizes.distribution is "platform". One row per contribution: a pool may
-- have several sponsors, each paying through their own CHIP Collect purchase.
-- Rows are created automatically, one open request per funder named in the
-- prizes, by reconcile_prize_funding_requests (006) when the tournament is
-- published and whenever its prizes change; the app then creates each CHIP
-- purchase and emails the funder the link.
--
-- cancelled_at marks a request that was superseded (the funder's share
-- changed, or the funder was dropped) or withdrawn (the tournament was
-- cancelled). Its CHIP purchase is cancelled too, but if it is paid anyway the
-- money is still booked: real money wins, and any surplus is residual.
--
-- The CHIP purchase `reference` is id::text. The paid contribution itself is
-- the type='prize_funding' ledger row in payments (payment_id), booked by
-- settle_prize_funding, which is what feeds
-- tournament_payout_summary.prize_pool_balance_cents. A pending or failed row
-- funds nothing.
--
-- Entry fees never fund prizes (src/lib/tournaments/prize-funding.ts), so
-- nothing here is ever netted against the organizer's revenue.
-- =============================================
CREATE TABLE prize_fundings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id       uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  funder_name         varchar(255) NOT NULL,
  funder_email        varchar(255) NOT NULL,
  amount_cents        integer NOT NULL,
  status              payment_status NOT NULL DEFAULT 'pending',
  chip_transaction_id varchar(255),           -- CHIP purchase id
  checkout_url        text,                   -- forwarded to the funder
  payment_method      varchar(50),
  payment_id          uuid REFERENCES payments(id) ON DELETE RESTRICT,
  paid_at             timestamptz,
  cancelled_at        timestamptz,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_prize_funding_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_prize_funding_paid_shape
    CHECK ((status = 'paid') = (payment_id IS NOT NULL AND paid_at IS NOT NULL))
);

-- =============================================
-- PRIZE AWARDS
-- Money OUT of a platform-distributed prize pool to a winning player, via CHIP
-- Send (#523). The organizer enters each winner after the event; a platform
-- admin approves the award before any money moves, because a wrong name here
-- is an irreversible transfer. Then it is sent exactly like a payout:
-- claim_prize_award_send, a CHIP send instruction with `reference` = id::text,
-- and settle_prize_award, which books the type='player_prize' ledger row that
-- drains prize_pool_balance_cents.
--
-- A live award is one not rejected and not failed. Only APPROVED live awards
-- reserve pool money (available_prize_pool_cents); one awaiting review does not.
-- As with payouts, a failed award is terminal: the organizer enters the winner
-- again and an admin approves the new row.
--
-- organization_id is the ORGANIZING org, for the same reason as on payouts: the
-- ledger row carries it, and the summary view groups on it.
-- bank_account_id is the account the money is sent to, snapshotted when the
-- send is claimed (the player may have no verified account at approval time).
-- user_id stays the winner; payee_user_id / payee_reason (#718) record whose
-- account that is and why: the winner's own, or a minor winner's guardian's
-- (prize_payees, 006).
--
-- A withdrawn award (#611) is one the organizer took back while it awaited
-- review: approval 'rejected' with withdrawn_at / withdrawn_by set and no
-- admin review. Reusing 'rejected' keeps it out of every rule for a live award.
-- =============================================
CREATE TYPE prize_payee_reason AS ENUM ('winner', 'guardian_of_minor');

CREATE TABLE prize_awards (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id            uuid NOT NULL REFERENCES tournaments(id)   ON DELETE RESTRICT,
  organization_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  -- The winner. SET NULL keeps the money record if the account is deleted;
  -- an award with no winner can't be sent (claim_prize_award_send).
  user_id                  uuid REFERENCES users(id) ON DELETE SET NULL,
  -- SET NULL, not RESTRICT as on payouts: deleting a player's account cascades
  -- to their bank accounts, and a paid prize must not block that. The money
  -- record survives in payments and on this row.
  bank_account_id          uuid REFERENCES player_bank_accounts(id) ON DELETE SET NULL,
  -- Which declared prize this is: a category name with its place, or a
  -- special prize's name with place NULL. Checked against tournaments.prizes.
  category                 varchar(255) NOT NULL,
  place                    varchar(50),
  amount_cents             integer NOT NULL,
  settled_amount_cents     integer,
  approval                 approval_status NOT NULL DEFAULT 'pending',
  status                   payout_status   NOT NULL DEFAULT 'pending',
  entered_by               uuid REFERENCES users(id) ON DELETE SET NULL,
  entered_at               timestamptz NOT NULL DEFAULT now(),
  reviewed_by              uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at              timestamptz,
  rejection_reason         text,
  chip_send_instruction_id bigint,
  chip_send_limit_id       bigint,
  chip_receipt_url         text,
  failure_reason           text,
  payment_id               uuid REFERENCES payments(id) ON DELETE RESTRICT,
  processed_at             timestamptz,  -- set once by settle_prize_award; the idempotency marker
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  withdrawn_by             uuid REFERENCES users(id) ON DELETE SET NULL,
  withdrawn_at             timestamptz,
  payee_user_id            uuid REFERENCES users(id) ON DELETE SET NULL,
  payee_reason             prize_payee_reason,

  CONSTRAINT chk_prize_award_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_prize_award_reviewed_at     CHECK (reviewed_at IS NULL OR reviewed_at >= entered_at),
  CONSTRAINT chk_prize_award_paid_shape      CHECK (status <> 'paid' OR (payment_id IS NOT NULL AND settled_amount_cents IS NOT NULL)),
  -- Nothing moves before an admin has approved it.
  CONSTRAINT chk_prize_award_moves_approved  CHECK (status = 'pending' OR approval = 'approved'),
  CONSTRAINT chk_prize_award_withdrawn_shape CHECK (
    withdrawn_at IS NULL
    OR (approval = 'rejected' AND reviewed_at IS NULL AND rejection_reason IS NULL)
  ),
  CONSTRAINT chk_prize_award_withdrawn_by CHECK (
    withdrawn_by IS NULL OR withdrawn_at IS NOT NULL
  )
);

COMMENT ON COLUMN prize_awards.payee_user_id IS
  'Whose bank account the award was sent to, snapshotted with bank_account_id when the send is claimed: the winner, or a minor winner''s guardian.';

COMMENT ON COLUMN prize_awards.payee_reason IS
  'Why the award went to that account: winner (their own) or guardian_of_minor.';

-- =============================================
-- AUDIT LOGS
-- Trigger-based audit trail for PDPA compliance.
-- Captures full row snapshots for regulated tables.
-- organization_id denormalized for efficient RLS scoping.
-- =============================================
CREATE TYPE audit_action AS ENUM ('INSERT', 'UPDATE', 'DELETE');

CREATE TABLE audit_logs (
  id               bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  table_name       varchar(50)  NOT NULL,
  record_id        text         NOT NULL,  -- text to support composite PKs
  action           audit_action NOT NULL,
  changed_by       uuid         REFERENCES users(id)         ON DELETE SET NULL,
  organization_id  uuid         REFERENCES organizations(id) ON DELETE SET NULL,
  context          varchar(100) NOT NULL DEFAULT 'trigger',
  old_data         jsonb,
  new_data         jsonb,
  created_at       timestamptz  NOT NULL DEFAULT now()
);

-- =============================================
-- WAITLIST
-- Pre-launch email capture, written by the pre-launch page with the service
-- role (#822). user_type is the role picked on the form, from the six in
-- src/lib/waitlist-roles.ts; it has no default, so a missing role fails rather
-- than being filed as a player. RLS and privileges: 004_rls.sql.
-- =============================================
CREATE TYPE waitlist_user_type AS ENUM ('player', 'organizer', 'parent', 'coach', 'arbiter', 'other');

CREATE TABLE waitlist (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      varchar(255) UNIQUE NOT NULL,
  user_type  waitlist_user_type NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- =============================================
-- BUG REPORTS
-- In-app bug reports (#616). Each one is filed as a GitHub issue on the
-- PUBLIC repo, so the issue never carries who sent it. This row is the private
-- half: the reporter (so support can follow up) and the report itself, saved
-- BEFORE GitHub is called so a failed filing loses nothing.
--
-- github_issue_number is NULL until the issue exists. A row still without one
-- and with filing_error set is a report support files by hand.
-- user_id is NULL for a signed-out reporter, and after account deletion.
-- context holds the technical details sent with the report (route, browser,
-- viewport, app version, Sentry event id). Never an IP address.
--
-- Written only by the server (POST /api/v1/feedback, service role).
-- =============================================
CREATE TABLE bug_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid REFERENCES users(id) ON DELETE SET NULL,
  description         text NOT NULL,
  details             text,
  context             jsonb NOT NULL DEFAULT '{}'::jsonb,
  github_issue_number integer,
  filed_at            timestamptz,
  filing_error        text,
  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_bug_report_description CHECK (description ~ '[^[:space:]]'),
  CONSTRAINT chk_bug_report_filed CHECK ((github_issue_number IS NULL) = (filed_at IS NULL))
);

-- =============================================
-- TOURNAMENT PAYOUT SUMMARY
-- Computed on demand from the payments ledger.
-- Every amount is read straight from the per-payment ledger columns
-- (gross_amount_cents / platform_fee_cents / net_amount_cents) rather than
-- re-derived from tournaments.commission_rate, so the figures always match
-- what was actually charged and split at payment time.
--   net_revenue = organizer's portion (net of platform fee AND refunds)
--   net_payout  = net_revenue - payouts already executed
--   prize_pool_balance = prize money paid in - prize money paid out
--
-- Prizes are NOT part of net_payout. Entry fees never fund prizes (see
-- src/lib/tournaments/prize-funding.ts), so subtracting them would charge sponsor-funded
-- prize money to the organizer's own revenue and underpay them by the whole pool.
--
-- This view only knows the ledger, so it subtracts PAID payouts only. How much
-- may leave right now, net of payouts still in flight, is available_payout_cents
-- (006_payment_functions.sql). Do not teach this view about the payouts table.
-- =============================================

-- Why view is preferred over materialized view:
-- 1. Financial accuracy matters: Always up-to-date with latest payments/refunds. No risk of stale data.
-- 2. Small dataset: payments per tournament are bounded by max_participants (typically hundreds).
-- The SUM aggregation is cheap.
-- 3. Infrequent reads: this is a dashboard/admin query, not a hot path hit on every page load.
-- There's no read performance problem to solve.
-- 4. Refresh complexity: we'd need a trigger on payments to keep it fresh,
-- which adds complexity for no real gain.
CREATE VIEW tournament_payout_summary AS
WITH payment_totals AS (
  SELECT
    tournament_id,
    organization_id,

    -- Registrations (paid): gross = what the player paid,
    -- platform_fee = platform's cut, net = organizer's portion.
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_registration_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS registration_fee_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_registration_cents,

    -- Refunds (paid): reverse the corresponding registration amounts.
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_refunded_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS refunded_fee_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_refunded_cents,

    -- Sponsor money paid in for the prize pool.
    SUM(CASE WHEN type = 'prize_funding' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_funding_cents,

    -- Prizes paid out to players.
    SUM(CASE WHEN type = 'player_prize' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prizes_cents,

    -- Payouts already executed to the organizer.
    SUM(CASE WHEN type = 'organizer_payout' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_payouts_cents

  FROM payments
  GROUP BY tournament_id, organization_id
)

SELECT
  tournament_id,
  organization_id,
  total_registration_cents,
  total_refunded_cents,
  total_prize_funding_cents,
  total_prizes_cents,
  total_payouts_cents,

  -- Gross collected from players, net of refunds (kept for reference).
  total_registration_cents - total_refunded_cents AS net_collected_cents,

  -- Platform's actual revenue, summed from the ledger (not re-derived).
  registration_fee_cents - refunded_fee_cents AS effective_platform_fee_cents,

  -- Organizer's revenue: net of platform fee and net of refunds.
  net_registration_cents - net_refunded_cents AS net_revenue_cents,

  -- Amount still owed to the organizer. No prize term, see the note above.
  (net_registration_cents - net_refunded_cents)
    - total_payouts_cents AS net_payout_cents,

  -- The ring-fenced prize pool: separate from everything the organizer is owed.
  total_prize_funding_cents - total_prizes_cents AS prize_pool_balance_cents
FROM payment_totals;
