-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- No GraphQL (#952): the app uses PostgREST only, and Supabase installs
-- pg_graphql by default.
DROP EXTENSION IF EXISTS pg_graphql;

-- =============================================
-- ROLES & PERMISSIONS (RBAC)
-- Data-driven roles instead of enums.
-- Scopes: 'global' (platform-wide), 'organization' (per-org)
--
-- Ids are sized to how big a table can grow (#955): an id that never leaves
-- the server is an identity integer (smallint here), not a uuid. UNIQUE (id,
-- scope) lets organization_memberships and organization_invitations point at
-- an organization-scope role only (#960).
-- =============================================
CREATE TYPE role_scope AS ENUM ('global', 'organization');

CREATE TABLE roles (
  id    smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  name  varchar(50) UNIQUE NOT NULL,
  scope role_scope NOT NULL,

  CONSTRAINT uq_roles_id_scope UNIQUE (id, scope)
);

CREATE TABLE permissions (
  id   smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  key  varchar(50) UNIQUE NOT NULL
);

CREATE TABLE role_permissions (
  role_id       smallint NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id smallint NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

-- =============================================
-- CANONICAL EMAIL
-- =============================================
-- The mailbox an address reaches (#286), so test@gmail.com, test+123@gmail.com
-- and t.e.s.t@googlemail.com count as one:
--   - lower-cased and trimmed
--   - a "+tag" sub-address dropped, on every domain (Gmail, Outlook, iCloud,
--     Fastmail, Proton and Google Workspace all deliver it to the base address)
--   - for gmail.com / googlemail.com only: dots dropped, and googlemail.com
--     read as gmail.com
-- Defined here, ahead of the tables, because users.email_canonical is
-- generated from it. It can't be dropped while that column uses it, and
-- replacing its body doesn't recompute stored values: a change to the rule
-- needs `UPDATE users SET email = email` afterwards.
CREATE OR REPLACE FUNCTION canonical_email(p_email text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = public
AS $$
DECLARE
  v_email  text := lower(btrim(p_email));
  v_at     int;
  v_local  text;
  v_domain text;
BEGIN
  IF strpos(v_email, '@') = 0 THEN
    RETURN v_email;
  END IF;

  v_at     := length(v_email) - strpos(reverse(v_email), '@') + 1;
  v_local  := left(v_email, v_at - 1);
  v_domain := substr(v_email, v_at + 1);

  IF strpos(v_local, '+') > 1 THEN
    v_local := split_part(v_local, '+', 1);
  END IF;

  IF v_domain IN ('gmail.com', 'googlemail.com') THEN
    v_local  := replace(v_local, '.', '');
    v_domain := 'gmail.com';
  END IF;

  RETURN v_local || '@' || v_domain;
END;
$$;

-- =============================================
-- USERS
-- An account registered on the platform (#1000). A person who plays is a
-- player_profiles row (below); a dependent is a player with no account.
-- The password itself is managed by Supabase Auth (auth.users.encrypted_password);
-- we never store our own copy. verified_at is set once the email is confirmed.
-- =============================================
-- id is the Supabase Auth id (auth.users.id; deleting the auth user deletes
-- the row). app_user_id() (003) is the caller's auth.uid() when a users row
-- exists, and NULL otherwise, so policies fail closed for a session with no
-- account. A users id is never a player id: player_profiles.id is always its
-- own random uuid.
-- terms_version records WHICH Terms of Service the user agreed to, not merely
-- that they ticked a box. The version is written by the signup route from
-- src/lib/reference/legal.ts (TERMS_VERSION) via handle_new_user — never from the request
-- body, since a client-supplied version is not evidence of anything. NULL on
-- rows created outside signup (seeds).
--
-- email_canonical (#286, #1001): the mailbox email reaches, GENERATED from
-- canonical_email(email) (a write to it is refused, SQLSTATE 428C9) and unique
-- among active users (idx_users_email_canonical_active, 002), so
-- test+1@gmail.com and t.e.s.t@gmail.com can't hold a second account. email is
-- stored lower-cased (the lower_email trigger, 003, #992); it's what mail is
-- sent to and what the user signs in with.
--
-- locale (#899): the language the person reads the site in, so emails go out
-- in it. Set from the page locale at sign-up (handle_new_user) and whenever a
-- signed-in user switches language; logging in sets the NEXT_LOCALE cookie
-- from it.
--
-- avatar_path (#963): the object path in the avatars bucket, never a full URL;
-- responses build the URL. It must sit in the user's own folder.
CREATE TYPE app_locale AS ENUM ('en', 'ms');

CREATE TABLE users (
  id                uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email             varchar(255) NOT NULL,  -- unique per mailbox through email_canonical
  avatar_path       varchar(255),
  verified_at       timestamptz,
  terms_version     varchar(20),
  terms_accepted_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  locale            app_locale NOT NULL DEFAULT 'en',
  email_canonical   varchar(255) GENERATED ALWAYS AS (canonical_email(email)) STORED,
  -- A version with no timestamp (or the reverse) is a half-written acceptance
  -- and proves nothing. Both or neither.
  CONSTRAINT chk_terms_shape
    CHECK ((terms_version IS NULL) = (terms_accepted_at IS NULL)),
  CONSTRAINT chk_users_avatar_path_own_folder
    CHECK (avatar_path IS NULL OR avatar_path ~ ('^users/' || id::text || '/[^/]+$')),
  -- lower_users_email (003) lower-cases email on every write (#992); this
  -- backs it if the trigger is ever bypassed.
  CONSTRAINT chk_users_email_lower
    CHECK (email = lower(email))
);

-- Global roles (e.g. platform admin)
CREATE TABLE user_global_roles (
  user_id uuid NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  role_id smallint NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);

-- =============================================
-- PLAYER PROFILES
-- The person who plays (#1000). id is its own uuid, always random, never a
-- users id: a player who signs up gets a fresh one too, so code never mistakes
-- a user id for a player id. user_id is the account the player signs in with
-- (one player per account; deleting the account deletes the player), NULL for
-- a dependent, who is reached through guardianships.
-- Every column that names a person who plays points here: registrations,
-- guardianships and account_claims (dependent_player_id), consents, bank
-- accounts, prize awards and tournament winners. Columns that name who acted
-- or paid (payer_user_id, every *_by, guardian_user_id, memberships, roles,
-- audit_logs.changed_by, payments.user_id) point at users.
-- Chess IDs are optional.
-- =============================================
CREATE TYPE gender AS ENUM ('male', 'female');
CREATE TYPE chess_title AS ENUM ('GM', 'WGM', 'IM', 'WIM', 'FM', 'WFM', 'CM', 'WCM');
-- OKU (Orang Kurang Upaya / disabled) verification state. Admin-verified via an
-- uploaded card, never self-declared; 'verified' is what gates OKU fee tiers.
CREATE TYPE oku_status AS ENUM ('none', 'pending', 'verified', 'rejected');

CREATE TABLE player_profiles (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  first_name            varchar(255) NOT NULL,
  last_name             varchar(255) NOT NULL,
  -- An address to reach a dependent who has no login (#712), for
  -- notifications only. Never a sign-in identity: a player with an account is
  -- reached at users.email, which is unique per mailbox, so a guardian typing
  -- a dependent's address there would stop that person from ever signing up
  -- with it.
  contact_email         varchar(255),
  date_of_birth         date,
  gender                gender,
  -- ISO 3166-1 alpha-2, upper case (#954). Readers match it as a code, never
  -- by name; the app's country list (src/lib/reference/countries.ts) names it.
  nationality           char(2),
  -- The player's claim to a federation id. Ratings and FIDE titles live in
  -- fide_ratings / mcf_ratings (below), keyed by that id. The FIDE sync
  -- (through Lichess, #767) runs when a fide_id is first saved and monthly;
  -- fide_rating_synced_at records when it last ran, and the name-verification
  -- columns whether the stored name matched the FIDE profile ("Last, First"):
  -- fide_name_verified NULL = not yet checked. FIDE ratings and title count
  -- only when it is true (ADR 0028).
  fide_id               integer,
  fide_rating_synced_at timestamptz,
  fide_name_verified    boolean,
  fide_verified_name    text,
  mcf_id                integer,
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
  updated_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_player_name_not_blank
    CHECK (btrim(first_name) <> '' AND btrim(last_name) <> ''),
  CONSTRAINT chk_player_contact_email_dependent_only
    CHECK (contact_email IS NULL OR user_id IS NULL),
  CONSTRAINT chk_player_contact_email_lower
    CHECK (contact_email = lower(contact_email)),
  CONSTRAINT chk_player_profiles_nationality_iso CHECK (nationality ~ '^[A-Z]{2}$'),
  -- Two-way status checks (#953): the reason exactly when rejected, a review
  -- time exactly when reviewed, and a card on file exactly when the status
  -- isn't 'none'. A verified card is never purged: only withdrawing it clears
  -- the path, and that resets the status to 'none' in the same update.
  CONSTRAINT chk_oku_rejection_reason
    CHECK ((oku_status = 'rejected') = (oku_rejection_reason IS NOT NULL)),
  CONSTRAINT chk_oku_reviewed_at
    CHECK ((oku_status IN ('verified', 'rejected')) = (oku_reviewed_at IS NOT NULL)),
  CONSTRAINT chk_oku_document_path
    CHECK ((oku_status <> 'none') = (oku_document_path IS NOT NULL)),
  CONSTRAINT chk_oku_reviewed_by
    CHECK (oku_reviewed_by IS NULL OR oku_reviewed_at IS NOT NULL),
  -- The card sits in the player's own oku/ folder, as the OKU upload service
  -- requires (#992, #1000).
  CONSTRAINT chk_oku_document_path_own_folder
    CHECK (oku_document_path IS NULL
           OR oku_document_path ~ ('^players/' || id::text || '/oku/[^/]+$')),
  CONSTRAINT chk_player_ids_positive
    CHECK (fide_id > 0 AND mcf_id > 0)
);

-- =============================================
-- FIDE AND MCF RATINGS (#1005)
-- Monthly history keyed by the federation's own player id:
--   fide_ratings (fide_id, month): standard_rating, rapid_rating,
--     blitz_rating (NULL when FIDE has none) and title.
--   mcf_ratings (mcf_id, month): rating, MCF's single national rating.
-- No foreign key to player_profiles: a rating belongs to the federation's
-- player, and a row can outlive a profile's claim to the id. Neither table is
-- audited (public data, rewritten monthly). Anyone may read them; only the
-- service role writes.
--
-- Month: the FIDE source (Lichess, #767) returns current ratings with no
-- rating-list period, so month is the first day of the Malaysia month the sync
-- ran in. Two syncs in one month overwrite one row; the next month adds a row.
-- The MCF import is #1007.
--
-- Readers: current_fide_ratings / current_mcf_ratings (views, below) and
-- current_fide_rating(player_profiles) / current_mcf_rating(player_profiles)
-- (003), the latest month per id. Neither gates on the name check: the app
-- applies fide_name_verified in one place (src/lib/fide/rating.ts). The sync
-- stores every month whatever the name check says, so a name fixed later
-- shows that month's ratings.
-- =============================================
CREATE TABLE fide_ratings (
  fide_id         integer     NOT NULL,
  month           date        NOT NULL,
  standard_rating smallint,
  rapid_rating    smallint,
  blitz_rating    smallint,
  title           chess_title,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fide_id, month),
  CONSTRAINT chk_fide_ratings_fide_id_positive CHECK (fide_id > 0),
  CONSTRAINT chk_fide_ratings_month_first_day
    CHECK (month = date_trunc('month', month::timestamp)::date),
  CONSTRAINT chk_fide_ratings_positive
    CHECK (standard_rating > 0 AND rapid_rating > 0 AND blitz_rating > 0)
);

CREATE TABLE mcf_ratings (
  mcf_id     integer     NOT NULL,
  month      date        NOT NULL,
  rating     smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mcf_id, month),
  CONSTRAINT chk_mcf_ratings_mcf_id_positive CHECK (mcf_id > 0),
  CONSTRAINT chk_mcf_ratings_month_first_day
    CHECK (month = date_trunc('month', month::timestamp)::date),
  CONSTRAINT chk_mcf_ratings_positive CHECK (rating > 0)
);

-- The latest month per id. security_invoker, so the caller's access to the
-- table applies.
CREATE VIEW current_fide_ratings WITH (security_invoker = true) AS
  SELECT DISTINCT ON (fide_id) *
  FROM fide_ratings
  ORDER BY fide_id, month DESC;

CREATE VIEW current_mcf_ratings WITH (security_invoker = true) AS
  SELECT DISTINCT ON (mcf_id) *
  FROM mcf_ratings
  ORDER BY mcf_id, month DESC;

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
-- (A legally appointed guardian for an adult who lacks capacity, and an
-- authorisation by document, aren't supported; each is one ALTER TYPE ... ADD
-- VALUE away, #958.)
-- The basis is always chosen, never inferred (not from OKU status either).
-- authorisation_method records how an adult's guardianship was established, so
-- it is NULL exactly when the basis is minor. terms_version / terms_accepted_at
-- are the Terms the guardian accepted when the row was created.
--
-- 'claimed' (#720): the dependent took their record over, which ends the
-- guardian's access.
--
-- Both references are ON DELETE RESTRICT: a dependent with payment
-- history must never disappear by cascade, and neither may the person who
-- acted for them. A guardian holds at most 10 active guardianships
-- (enforce_guardianship_limit, 003). Audited, and kept out of
-- audit_log_retention(): it is the evidence of who was allowed to act, and pay,
-- for whom.
-- =============================================
CREATE TYPE guardianship_relationship AS ENUM ('parent', 'legal_guardian', 'carer', 'coach', 'other');
CREATE TYPE guardianship_basis AS ENUM ('minor', 'authorised');
CREATE TYPE guardianship_status AS ENUM ('active', 'revoked', 'claimed');
CREATE TYPE guardianship_authorisation_method AS ENUM ('player_invite', 'guardian_attestation');

CREATE TABLE guardianships (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guardian_user_id      uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  dependent_player_id   uuid NOT NULL REFERENCES player_profiles(id) ON DELETE RESTRICT,
  relationship          guardianship_relationship NOT NULL,
  basis                 guardianship_basis NOT NULL,
  status                guardianship_status NOT NULL DEFAULT 'active',
  terms_version         varchar(20) NOT NULL,
  terms_accepted_at     timestamptz NOT NULL,
  authorisation_method  guardianship_authorisation_method,
  created_at            timestamptz NOT NULL DEFAULT now(),
  revoked_at            timestamptz,

  CONSTRAINT uq_guardianship_pair UNIQUE (guardian_user_id, dependent_player_id),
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
-- account, the player gets a link, sets a password, and signup creates the
-- account and LINKS the existing player_profiles row to it
-- (link_claimed_account, 003) instead of creating a new player.
-- player_profiles.id never changes, so registrations, profile and history stay
-- put.
--
-- One row per handover attempt. Only the SHA-256 of the emailed token is
-- stored (token_hash). 72-hour expiry, single use: accepting flips status to
-- 'accepted' and records the auth user it was bound to. At most one pending
-- claim per dependent (uq_account_claims_one_pending, 002); starting another
-- cancels the earlier one. email is the player's address, lower-cased; the
-- account it creates must reach that mailbox (canonical_email). The guardian
-- and the dependent are both ON DELETE RESTRICT, like guardianships.
--
-- Server-only (#955): nothing reads claims with a user client, so no client
-- role has any privilege on the table. The id never leaves the server, so it
-- is an identity integer.
-- =============================================
CREATE TYPE account_claim_status AS ENUM ('pending', 'accepted', 'cancelled');

CREATE TABLE account_claims (
  id                integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  dependent_player_id uuid NOT NULL REFERENCES player_profiles(id) ON DELETE RESTRICT,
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
  CONSTRAINT chk_account_claim_accepted
    CHECK ((status = 'accepted') = (accepted_at IS NOT NULL AND auth_user_id IS NOT NULL)),
  CONSTRAINT chk_account_claim_cancelled
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT chk_account_claim_expires_after_created CHECK (expires_at > created_at)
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
  -- The object path in the avatars bucket, in the organization's own folder
  -- (#963); responses build the URL.
  avatar_path           varchar(255),
  links                 jsonb,  -- an array of OrgLink: [{"label": "...", "url": "https://..."}]
  email                 varchar(255),
  phone                 varchar(16),  -- E.164, any country (#953)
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
  entity_type           org_entity_type NOT NULL,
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
  -- When the organiser partnership ended (#669), starting the 1-year retention
  -- clock for the business verification documents. Kept in step by
  -- track_organization_partnership_end (003): a rejection sets it to the
  -- rejection time (a rejected organization never became a partner), a
  -- resubmission clears it (the documents are under review again), and a soft
  -- delete sets it unless the clock already runs. end_organization_partnership
  -- records the end of an approved organization's partnership (terminated by
  -- MY Chess Tour, at the organizer's request, or on breach under Organizer
  -- Agreement clause 11; docs/wiki/organization-offboarding.md).
  partnership_ended_at  timestamptz,
  -- Both or neither — a version with no timestamp is not an acceptance.
  CONSTRAINT chk_agreement_shape
    CHECK ((agreement_version IS NULL) = (agreement_accepted_at IS NULL)),
  CONSTRAINT chk_organization_phone_e164
    CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT chk_organization_registration_number
    CHECK ((entity_type = 'individual') = (registration_number IS NULL)),
  -- Two-way status checks (#953): a column set in exactly one state is checked
  -- both ways, so neither side can drift.
  CONSTRAINT chk_organization_reviewed_at
    CHECK ((approval_status <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_organization_rejection_reason
    CHECK ((approval_status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_organizations_avatar_path_own_folder
    CHECK (avatar_path IS NULL OR avatar_path ~ ('^organizations/' || id::text || '/[^/]+$')),
  -- One-way x_by => x_at (#992): whoever reviewed or accepted is recorded only
  -- with the time it happened. One-way because the *_by columns are
  -- ON DELETE SET NULL. The same rule recurs on the tables below.
  CONSTRAINT chk_organization_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL),
  CONSTRAINT chk_organization_agreement_accepted_by
    CHECK (agreement_accepted_by IS NULL OR agreement_accepted_at IS NOT NULL),
  CONSTRAINT chk_organization_links_array
    CHECK (jsonb_typeof(links) = 'array')
);

COMMENT ON COLUMN organizations.partnership_ended_at IS
  'When the organiser partnership ended, starting the 1-year retention clock for business verification documents (#669): rejection, soft deletion, or end_organization_partnership. Cleared when a rejected application is resubmitted.';

-- =============================================
-- ORGANIZATION APPLICATION EVENTS (#582)
-- The history of an organizer application. A rejected application is amended
-- in place and resubmitted (resubmit_organization_application, 003), back to
-- 'pending', so the organizations row only holds the latest decision; this
-- table keeps every submission and verdict. Server-only, so the id is an
-- identity integer (#955).
-- =============================================
CREATE TYPE org_application_event AS ENUM ('submitted', 'resubmitted', 'approved', 'rejected');

CREATE TABLE organization_application_events (
  id              integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event           org_application_event NOT NULL,
  reason          text,                    -- the rejection reason, on 'rejected'
  actor_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_application_event_reason CHECK ((event = 'rejected') = (reason IS NOT NULL))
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
  CONSTRAINT chk_bank_verified_at  CHECK ((status = 'verified') = (verified_at IS NOT NULL)),
  CONSTRAINT chk_bank_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_bank_name_review_shape
    CHECK ((name_reviewed_at IS NULL) = (name_review_note IS NULL)),
  CONSTRAINT chk_bank_name_reviewed_by
    CHECK (name_reviewed_by IS NULL OR name_reviewed_at IS NOT NULL)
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
  player_id            uuid NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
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
  CONSTRAINT chk_player_bank_verified_at  CHECK ((status = 'verified') = (verified_at IS NOT NULL)),
  CONSTRAINT chk_player_bank_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_player_bank_name_review_shape
    CHECK ((name_reviewed_at IS NULL) = (name_review_note IS NULL)),
  CONSTRAINT chk_player_bank_name_reviewed_by
    CHECK (name_reviewed_by IS NULL OR name_reviewed_at IS NOT NULL)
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
-- for the player they act for. The row is still the player's (player_id); it
-- names who recorded it and the guardianship basis they acted under, which
-- decides the wording agreed to.
--
-- Written only by record_sensitive_data_consent (003); clients cannot write
-- (004) and no one can UPDATE a row (guard_consent_immutable, 003).
-- granted_by is ON DELETE RESTRICT (#953): SET NULL would break
-- chk_consent_on_behalf, so the account deletion runbook deals with it first.
-- =============================================
CREATE TYPE sensitive_data_category AS ENUM ('health', 'financial');

CREATE TABLE sensitive_data_consents (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  player_id  uuid NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  category   sensitive_data_category NOT NULL,
  granted    boolean NOT NULL,
  version    varchar(20),
  created_at timestamptz NOT NULL DEFAULT now(),
  granted_by      uuid REFERENCES users(id) ON DELETE RESTRICT,
  on_behalf_basis guardianship_basis,
  -- A grant names the wording agreed to; a withdrawal names none.
  CONSTRAINT chk_consent_version CHECK (granted = (version IS NOT NULL)),
  CONSTRAINT chk_consent_on_behalf
    CHECK ((granted_by IS NULL) = (on_behalf_basis IS NULL))
);

COMMENT ON COLUMN sensitive_data_consents.granted_by IS
  'Who recorded this row when it was not the data subject (player_id): their guardian or helper. NULL means the player recorded it themselves.';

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
--
-- Retention (#669): the Privacy Policy keeps these documents for up to 1 year
-- after the organiser partnership ends (organizations.partnership_ended_at).
-- The daily purge (POST /api/v1/cron/organization-documents) takes its work
-- list from organization_documents_due_for_purge (003), removes the files
-- through the Storage API, which SQL can't do, then deletes the rows. Their
-- audit rows already redact the storage path and file name.
--
-- organization_id is ON DELETE RESTRICT: a cascade would drop the rows and
-- orphan the files, which nothing could then find. An organization is
-- soft-deleted; a hard delete has to purge its documents first. One row per
-- stored file (#953).
-- =============================================
CREATE TYPE org_document_type AS ENUM ('ssm', 'ros', 'authorization_letter', 'identity_document', 'other');

CREATE TABLE organization_documents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  doc_type          org_document_type NOT NULL,
  storage_path      text NOT NULL,
  original_filename varchar(255),
  uploaded_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uniq_organization_documents_storage_path UNIQUE (storage_path)
);

-- Organizations whose documents must outlive the retention clock: an
-- outstanding claw-back, a dispute, a legal hold. Operations add and remove
-- rows. Service role only.
CREATE TABLE organization_document_holds (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  reason          text NOT NULL,
  held_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  held_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_document_hold_reason CHECK (btrim(reason) <> '')
);

COMMENT ON TABLE organization_document_holds IS
  'Organizations whose business verification documents are kept past the 1-year retention clock (#669): an outstanding claw-back, a dispute, a legal hold. Service role only.';

-- =============================================
-- ORGANIZATION MEMBERSHIPS
-- Links users to organizations with data-driven roles.
--
-- role_scope (#960) is fixed to 'organization' and the role FK is (role_id,
-- role_scope) -> roles (id, scope), so a membership can never hold a global
-- role such as platform_admin. An organization with members has exactly one
-- owner: the deferred enforce_single_owner trigger (003) checks it at commit,
-- so a transfer can swap two roles inside one transaction.
-- =============================================
CREATE TABLE organization_memberships (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id         smallint NOT NULL,
  role_scope      role_scope NOT NULL DEFAULT 'organization',
  joined_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id),

  CONSTRAINT chk_organization_memberships_role_scope CHECK (role_scope = 'organization'),
  CONSTRAINT organization_memberships_role_fkey
    FOREIGN KEY (role_id, role_scope) REFERENCES roles (id, scope) ON DELETE RESTRICT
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
--
-- created_at is when the invitation was first sent and never changes;
-- last_sent_at is the latest send, which a resend moves along with expires_at
-- (#961). Addresses are matched by mailbox (canonical_email()), as for helper
-- invitations and account claims. role_scope works as on
-- organization_memberships (#960).
-- =============================================
CREATE TYPE invitation_status AS ENUM ('pending', 'accepted', 'declined', 'revoked');

CREATE TABLE organization_invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email           varchar(255) NOT NULL,
  role_id         smallint NOT NULL,
  role_scope      role_scope NOT NULL DEFAULT 'organization',
  token_hash      char(64) NOT NULL UNIQUE,
  status          invitation_status NOT NULL DEFAULT 'pending',
  invited_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  responded_at    timestamptz,
  responded_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  last_sent_at    timestamptz NOT NULL DEFAULT now(),
  -- Stored lowercased, like users.email. Matching goes through
  -- canonical_email() on both sides, so +tags and Gmail dots match too.
  CONSTRAINT chk_invitation_email_lower CHECK (email = lower(email)),
  -- Pending exactly while nobody has answered it.
  CONSTRAINT chk_invitation_responded CHECK ((status = 'pending') = (responded_at IS NULL)),
  CONSTRAINT chk_invitation_sent_after_created CHECK (last_sent_at >= created_at),
  CONSTRAINT chk_invitation_expires_after_sent CHECK (expires_at > last_sent_at),
  CONSTRAINT chk_invitation_responded_by
    CHECK (responded_by IS NULL OR responded_at IS NOT NULL),
  CONSTRAINT chk_organization_invitations_role_scope CHECK (role_scope = 'organization'),
  CONSTRAINT organization_invitations_role_fkey
    FOREIGN KEY (role_id, role_scope) REFERENCES roles (id, scope) ON DELETE RESTRICT
);

-- =============================================
-- HELPER INVITATIONS (#719)
-- A player who already has an account (for example a blind player who signed
-- up with a screen reader) invites a carer to help. Accepting creates a
-- guardianship over the player: basis 'authorised', authorisation_method
-- 'player_invite'. The player keeps their login, and the invitation is the
-- consent record. A second, dependent record for them would split one person
-- into two identities, so this is the only way in.
--
-- Only the SHA-256 of the emailed token is stored, as for organization
-- invitations. 72-hour expiry from the last send (last_sent_at; created_at
-- stays the first send, #961), single use.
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
  last_sent_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_helper_invitation_email_lower CHECK (email = lower(email)),
  CONSTRAINT chk_helper_invitation_relationship
    CHECK (relationship <> 'legal_guardian'),
  CONSTRAINT chk_helper_invitation_responded
    CHECK ((status = 'pending') = (responded_at IS NULL)),
  CONSTRAINT chk_helper_invitation_accepted_links_guardianship
    CHECK ((status = 'accepted') = (guardianship_id IS NOT NULL)),
  CONSTRAINT chk_helper_invitation_sent_after_created
    CHECK (last_sent_at >= created_at),
  CONSTRAINT chk_helper_invitation_expires_after_sent CHECK (expires_at > last_sent_at),
  CONSTRAINT chk_helper_invitation_responded_by
    CHECK (responded_by IS NULL OR responded_at IS NOT NULL)
);

-- =============================================
-- COMMISSION SCHEDULE (#856)
-- Platform admins can change the commission (#857), so it can't be a column
-- default. One row per scheduled change: the rate, when it takes effect, who
-- scheduled it and when, and who cancelled it if anyone did. Written only by
-- schedule_commission_change and cancel_commission_change (006), which check
-- platform.manage themselves:
--   * one pending change at a time, so "increase" always means higher than the
--     rate in effect now;
--   * an increase takes effect at least 28 days after it's scheduled;
--   * a reduction takes effect at any time, and a date in the past means now,
--     so the history never shows a rate in effect before it was scheduled.
-- The rate in effect at a moment is commission_rate_at(moment): the latest
-- uncancelled change effective at or before it. Each tournament's rate is
-- fixed when it leaves draft (fix_commission_rate, 006). Seeded below with 8%,
-- effective at once.
-- =============================================
CREATE TABLE commission_rates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate         numeric(5,2) NOT NULL,
  effective_at timestamptz NOT NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT chk_commission_rates_rate
    CHECK (rate >= 0 AND rate <= 100),
  CONSTRAINT chk_commission_rates_cancelled_by
    CHECK (cancelled_by IS NULL OR cancelled_at IS NOT NULL)
);

COMMENT ON TABLE commission_rates IS
  'Platform commission schedule (#856). The rate in effect at a moment is commission_rate_at(moment). Written only by schedule_commission_change and cancel_commission_change.';

INSERT INTO commission_rates (rate, effective_at) VALUES (8, now());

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

-- format and time control are typed columns (#956): jsonb is kept for
-- open-ended lists and maps only (entry fees, prizes, restrictions).
CREATE TYPE tournament_format_type AS ENUM ('classical', 'rapid', 'blitz');
CREATE TYPE pairing_system AS ENUM ('swiss', 'round_robin', 'knockout');

CREATE TABLE tournaments (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NOT NULL and RESTRICT (#953): organizations are soft-deleted, and a hard
  -- delete must never orphan a tournament with money on it.
  organization_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name                        varchar(255) NOT NULL,
  slug                        varchar(255), -- public URL identity; assigned at publish (NULL for drafts). Unique index in 002_indexes.sql.
  description                 text,
  -- A draft stores NULL for what it hasn't filled in yet, never a stand-in
  -- (#988): the venue, the dates, the deadline and max_participants are
  -- required only once the tournament leaves draft (the chk_tournament_*_set
  -- CHECKs below).
  venue_name                  varchar(255),
  venue_state                 varchar(50),
  venue_address               text,
  -- ISO 3166-1 alpha-2 of the venue. Deliberately separate from `timezone`
  -- below: the country decides which payout rails and currency a tournament's
  -- money moves on, the timezone decides how its dates read. A country can span
  -- several zones, so neither derives from the other.
  -- The set an organizer may pick from is enforced in the app
  -- (SUPPORTED_COUNTRIES in src/lib/tournaments/venues.ts), which also owns venue_state.
  -- Upper case, char(2) (#954).
  venue_country               char(2)     NOT NULL DEFAULT 'MY',
  -- IANA timezone of the venue: a tournament's times belong to where it is played, not to whoever is reading them.
  -- start_date/end_date are calendar dates in this zone, timestamptz columns are instants displayed in it,
  -- and ongoing/upcoming/past is judged against "now" here.
  -- The set an organizer may pick from is enforced in the app (VENUE_TIME_ZONES in src/lib/tournaments/datetime.ts).
  timezone                    varchar(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
  start_date                  date,
  end_date                    date,
  registration_deadline       timestamptz,
  -- The format: all three stay NULL on a draft that hasn't set them.
  format_type                 tournament_format_type,
  rounds                      smallint,
  pairing_system              pairing_system,
  -- The time control: 90 minutes + 30 seconds a move is (90, 30, 0).
  base_minutes                smallint NOT NULL DEFAULT 0,
  increment_seconds           smallint NOT NULL DEFAULT 0,
  delay_seconds               smallint NOT NULL DEFAULT 0,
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
  -- A list of {"type": ..., "value": ...} items; a nationality item's value is
  -- an ISO 3166-1 alpha-2 code (#954, chk_tournaments_restriction_nationality_iso).
  restrictions                jsonb,
  max_participants            integer,
  -- MCT's commission (%), up to 2 decimal places, taken from the organizer's
  -- revenue; players pay the entry fee alone (#851). No default, and NULL while
  -- a draft: fix_commission_rate (006) sets it to commission_rate_at(now()) when
  -- the tournament leaves draft (published, or pending_funding for a
  -- platform-distributed prize pool) and refuses any change after that (#856).
  commission_rate             numeric(5,2),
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
  -- A platform-distributed tournament still awaiting funding close to its
  -- registration deadline reminds the organizer once (#612). The daily payout
  -- run cancels it if its start date arrives unfunded
  -- (cancel_unfunded_tournament, 006).
  funding_reminder_sent_at    timestamptz,

  CONSTRAINT chk_dates_order
    CHECK (end_date >= start_date),
  -- Dates are compared at the venue (#988): the start instant is midnight of
  -- start_date in the venue's timezone, as tournament_start_instant computes
  -- it. A NULL date (a draft) passes, as a CHECK on NULL does.
  CONSTRAINT chk_registration_deadline
    CHECK (registration_deadline <= (start_date::timestamp AT TIME ZONE timezone)),
  -- The commission schedule (commission_rates) is what limits the rate.
  CONSTRAINT chk_commission_rate
    CHECK (commission_rate BETWEEN 0 AND 100),
  -- Fixed exactly when the tournament leaves draft; fix_commission_rate (006)
  -- keeps this, and nothing moves a tournament back to draft.
  CONSTRAINT chk_commission_rate_fixed
    CHECK ((status = 'draft') = (commission_rate IS NULL)),
  CONSTRAINT chk_published_at
    CHECK (published_at IS NULL OR (
      published_at <= registration_deadline
      AND published_at <= (start_date::timestamp AT TIME ZONE timezone)
    )),
  CONSTRAINT chk_tournament_published_by
    CHECK (published_by IS NULL OR published_at IS NOT NULL),
  -- What a tournament must have once it leaves draft (#988); publish
  -- validation already requires it.
  CONSTRAINT chk_tournament_dates_set
    CHECK (status = 'draft' OR (
      start_date IS NOT NULL AND end_date IS NOT NULL AND registration_deadline IS NOT NULL
    )),
  CONSTRAINT chk_tournament_venue_set
    CHECK (status = 'draft' OR (
      venue_name IS NOT NULL AND venue_state IS NOT NULL AND venue_address IS NOT NULL
    )),
  CONSTRAINT chk_tournament_venue_not_blank
    CHECK (
      (venue_name IS NULL OR btrim(venue_name) <> '')
      AND (venue_state IS NULL OR btrim(venue_state) <> '')
      AND (venue_address IS NULL OR btrim(venue_address) <> '')
    ),
  CONSTRAINT chk_tournament_max_participants_set
    CHECK (status = 'draft' OR max_participants IS NOT NULL),
  CONSTRAINT chk_tournament_format_set
    CHECK (status = 'draft' OR (
      format_type IS NOT NULL AND rounds IS NOT NULL AND pairing_system IS NOT NULL
      AND base_minutes > 0
    )),
  CONSTRAINT chk_tournament_restrictions_array
    CHECK (jsonb_typeof(restrictions) = 'array'),
  CONSTRAINT chk_tournament_entry_fees_object
    CHECK (jsonb_typeof(entry_fees) = 'object'),
  CONSTRAINT chk_tournament_prizes_object
    CHECK (jsonb_typeof(prizes) = 'object'),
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
    CHECK (beneficiary_accepted_at IS NULL OR beneficiary_organization_id IS NOT NULL),
  -- What a draft has and a published tournament doesn't (#953).
  CONSTRAINT chk_tournament_draft_slug
    CHECK ((status = 'draft') = (slug IS NULL)),
  CONSTRAINT chk_tournament_draft_published_at
    CHECK ((status = 'draft') = (published_at IS NULL)),
  CONSTRAINT chk_tournament_draft_registration_closed_at
    CHECK ((status = 'draft') = (registration_closed_at IS NULL)),
  CONSTRAINT chk_tournament_max_participants
    CHECK (max_participants > 0),
  CONSTRAINT chk_tournaments_rounds_positive CHECK (rounds > 0),
  CONSTRAINT chk_tournaments_base_minutes CHECK (base_minutes >= 0),
  CONSTRAINT chk_tournaments_increment_seconds CHECK (increment_seconds >= 0),
  CONSTRAINT chk_tournaments_delay_seconds CHECK (delay_seconds >= 0),
  CONSTRAINT chk_tournaments_venue_country_iso CHECK (venue_country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_tournaments_restriction_nationality_iso CHECK (
    NOT jsonb_path_exists(
      restrictions,
      '$[*] ? (@.type == "nationality" && (@.value.type() != "string" || !(@.value like_regex "^[A-Z]{2}$")))'
    )
  )
);

COMMENT ON COLUMN tournaments.commission_rate IS
  'MCT''s commission (%), taken from the organizer''s revenue. NULL while a draft; fixed to commission_rate_at(now()) when the tournament leaves draft, and never changed after that (fix_commission_rate, #856).';
COMMENT ON COLUMN tournaments.funding_reminder_sent_at IS
  'When the organizer was reminded that this tournament is still awaiting prize funding close to its registration deadline (#612). Set once by claim_funding_reminder.';

-- =============================================
-- TOURNAMENT CANCELLATION REQUESTS
-- Approval workflow for cancelling a PUBLISHED tournament.
-- An organizer files a request; the tournament stays 'published' until a
-- platform admin approves it, at which point review_tournament_cancellation()
-- flips tournaments.status to 'cancelled' and queues a refund per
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
    CHECK (reviewed_at IS NULL OR reviewed_at >= created_at),
  CONSTRAINT chk_cancellation_review_shape
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_cancellation_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_cancellation_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL),
  CONSTRAINT chk_cancellation_reason CHECK (btrim(reason) <> '')
);

-- =============================================
-- TOURNAMENT SCHEDULE ITEMS (#524)
-- A tournament's agenda: one row per item ("Round 1", "Prize giving"), each
-- with an absolute start and end instant. Instants, not local times: the app
-- converts the organizer's wall-clock times at the venue before writing, and
-- tournament_end_instant compares ends_at with other instants.
--
-- Optional, and editable until the tournament starts, after a payment too: the
-- dates are what a player paid for, and they stay locked; the times inside
-- those days are logistics. Every item lies inside the tournament's dates at
-- the venue; replace_tournament_schedule (003), the only writer, checks that.
-- When the start date moves (an edit before payment, or an approved
-- reschedule) the items move with it by whole days at the venue's wall clock
-- (shift_tournament_schedule, 003). No surrogate id (#955): (tournament_id,
-- sort_order) is the key.
-- =============================================
CREATE TABLE tournament_schedule_items (
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  title         varchar(120) NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  sort_order    smallint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tournament_id, sort_order),
  CONSTRAINT chk_schedule_title CHECK (btrim(title) <> ''),
  CONSTRAINT chk_schedule_order CHECK (ends_at >= starts_at),
  CONSTRAINT chk_schedule_sort_order CHECK (sort_order >= 0)
);

COMMENT ON TABLE tournament_schedule_items IS
  'A tournament''s agenda (#524). starts_at/ends_at are absolute instants; the app reads them at the venue''s timezone. Written only by replace_tournament_schedule.';

-- =============================================
-- REGISTRATIONS
-- A player's registration for a tournament.
-- =============================================
CREATE TYPE registration_status AS ENUM ('pending_payment', 'failed_payment', 'cancelled_payment', 'confirmed', 'withdrawn');
-- pending_payment: just registered, awaiting payment
-- failed_payment: payment attempted but failed (e.g. card declined, or user cancelled on CHIP)
-- cancelled_payment: system-cancelled when the payment window (hold) expired without payment
-- confirmed: payment successful and registration confirmed
-- withdrawn: the player took the refund a reschedule offered (#592) and left
--   the tournament, which frees the seat. Final: guard_withdrawn_registration
--   (003) refuses to point it at a new payment.

-- The pricing tier a registration was charged at (start_checkout refuses any
-- other, #953), and why the system cancelled one.
CREATE TYPE registration_fee_tier AS ENUM
  ('standard', 'early_bird', 'titled_players', 'rating_based', 'age_based');
CREATE TYPE registration_cancellation_reason AS ENUM
  ('checkout_superseded', 'payment_expired', 'rescheduled_refund');

CREATE TABLE registrations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id             uuid REFERENCES player_profiles(id)      ON DELETE SET NULL,
  tournament_id         uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  fee_tier              registration_fee_tier NOT NULL,      -- tier of the CURRENT attempt; overwritten on retry. History is payments.fee_tier
  status                registration_status NOT NULL DEFAULT 'pending_payment',
  registered_at         timestamptz NOT NULL DEFAULT now(), -- imply when player initiates registration (payment could be pending)
  confirmed_at          timestamptz,                        -- when payment is confirmed and registration is finalized
  cancelled_at          timestamptz,                        -- when the system cancels the registration (timeout, superseded checkout) or the player withdraws after a reschedule
  cancellation_reason   registration_cancellation_reason,
  -- Who paid is checkout_attempts.payer_user_id (#506, ADR 0032).
  UNIQUE (player_id, tournament_id),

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
    CHECK ((status IN ('cancelled_payment', 'withdrawn')) = (cancelled_at IS NOT NULL)),
  -- Confirmed exactly on confirmed and withdrawn rows (a registration is only
  -- withdrawn from confirmed), and the reason travels with cancelled_at (#992).
  CONSTRAINT chk_registration_confirmed_shape
    CHECK ((status IN ('confirmed', 'withdrawn')) = (confirmed_at IS NOT NULL)),
  CONSTRAINT chk_registration_cancellation_reason
    CHECK ((cancellation_reason IS NULL) = (cancelled_at IS NULL))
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
-- prize_return (#610): pool money paid back out to a funder, a CHIP Collect
-- partial refund of their prize_fundings purchase or a return recorded by
-- hand. It drains prize_pool_balance_cents and, like the other prize types,
-- never touches net_payout_cents.
-- chargeback (#916): money CHIP pulled back on a payer's dispute, booked like a
-- refund (see chargebacks below).
--
-- The ledger holds no CHIP ids (#957): each payments row is reached from its
-- source row, and the source row holds the CHIP id (checkout_attempts and
-- prize_fundings chip_purchase_id, refunds and prize_returns chip_refund_id,
-- payouts and prize_awards chip_send_instruction_id, chargebacks
-- chip_payment_id).
CREATE TYPE payment_type AS ENUM ('registration', 'refund', 'organizer_payout', 'player_prize', 'prize_funding', 'adjustment', 'prize_return', 'chargeback');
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
  currency          char(3) NOT NULL DEFAULT 'MYR',  -- ISO 4217
  chip_purchase_id  varchar(255),
  checkout_url      text,
  payment_method    varchar(50),
  due_at            timestamptz NOT NULL,
  paid_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_checkout_attempt_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_checkout_attempt_paid_at
    CHECK ((status = 'paid') = (paid_at IS NOT NULL))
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
  organization_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  gross_amount_cents          integer NOT NULL,                   -- what the payer actually paid
  platform_fee_cents          integer NOT NULL DEFAULT 0,         -- MCT's commission, borne by the organizer
  net_amount_cents            integer NOT NULL,                   -- what the recipient nets. net_amount = gross_amount - platform_fee
  -- The fee tier this attempt was priced at, so the ledger records why it
  -- charged what it did. registrations.fee_tier is the tier of the CURRENT
  -- attempt only and changes on a retry (a corrected DOB, an OKU verification
  -- landing between attempts); this is the tier AS CHARGED, and never changes.
  -- Count tiers from here, not from registrations. NULL on non-registration
  -- rows.
  fee_tier                    registration_fee_tier,
  currency                    char(3) NOT NULL DEFAULT 'MYR',     -- ISO 4217
  payment_method              varchar(50),
  status                      payment_status NOT NULL DEFAULT 'pending',
  paid_at                     timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  -- chargeback rows only: the chargeback they book (FK added below, after
  -- chargebacks).
  chargeback_id               uuid,
  -- adjustment rows only (#991): the bank or transfer reference ops quote for
  -- money the organizer paid back (record_payout_adjustment, 006).
  manual_reference            text,

  -- A registration line item always belongs to an attempt, and its purchase id
  -- and link live on that attempt only.
  CONSTRAINT chk_registration_payment_attempt
    CHECK ((type = 'registration') = (checkout_attempt_id IS NOT NULL)),
  CONSTRAINT chk_chargeback_payment_link
    CHECK ((type = 'chargeback') = (chargeback_id IS NOT NULL)),
  CONSTRAINT chk_payment_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_payment_paid_at
    CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CONSTRAINT chk_payment_net_amount
    CHECK (net_amount_cents = gross_amount_cents - platform_fee_cents),
  -- A fee tier exactly on registration payments; registration and refund
  -- payments name their registration (#992).
  CONSTRAINT chk_payment_fee_tier
    CHECK ((type = 'registration') = (fee_tier IS NOT NULL)),
  CONSTRAINT chk_payment_registration_link
    CHECK (type NOT IN ('registration', 'refund') OR registration_id IS NOT NULL),
  -- An adjustment is money the organizer paid back to the platform (#991): a
  -- cancelled tournament's payout they return so the refunds can go out, or a
  -- chargeback shortfall they repay. It is booked against the organizing
  -- organization with no registration, gross = net, no platform fee, and a
  -- positive amount.
  CONSTRAINT chk_payment_manual_reference
    CHECK ((type = 'adjustment') = (manual_reference IS NOT NULL)),
  CONSTRAINT chk_payment_manual_reference_not_blank
    CHECK (manual_reference IS NULL OR btrim(manual_reference) <> ''),
  CONSTRAINT chk_payment_adjustment_shape
    CHECK (type <> 'adjustment' OR (
      registration_id IS NULL AND checkout_attempt_id IS NULL AND user_id IS NULL
      AND gross_amount_cents > 0 AND platform_fee_cents = 0
    ))
);

COMMENT ON COLUMN payments.user_id IS
  'The payer: whose money this row moves. For a registration payment this is an account, while registrations.player_id is the participant, who may be someone else (#708, #1000). A refund row copies it from the payment it refunds.';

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
-- When processed, a payment record of type 'refund' is created, and payment_id
-- points at it (#957).
--
-- Refunds happen only when the organizer cancels the tournament, when a player
-- takes the refund a reschedule offers (#592), or when an admin refunds in the
-- CHIP dashboard and the webhook records it (record_out_of_band_refund, #498).
--
-- There is no approval step and no status column (#989). A refund's state is
-- derived, as for prize_returns:
--   settled    processed_at IS NOT NULL
--   failed     failed_at IS NOT NULL (kept after a successful retry, as history)
--   in flight  last_fired_at IS NOT NULL
-- A registration is refunded at most once (uniq_refund_per_registration, 002).
-- =============================================
CREATE TYPE refund_reason AS ENUM
  ('tournament_cancelled', 'tournament_rescheduled', 'chip_dashboard');

CREATE TABLE refunds (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id       uuid NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
  refund_amount_cents   integer NOT NULL,
  reason                refund_reason NOT NULL,
  requested_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at          timestamptz NOT NULL DEFAULT now(),
  chip_refund_id        varchar(255),
  processed_at          timestamptz,
  -- When CHIP first reported this refund failed. Set once by settle_refund and
  -- kept after a later successful retry, as history; processed_at is what says
  -- the money went back. Gates the one "refund failed" email (#512).
  failed_at             timestamptz,
  -- When the app last asked CHIP for this refund (claim_refund_fire, #497). A
  -- refund awaiting its payment.refunded webhook is unprocessed too, so this is
  -- what tells "fired a moment ago" apart from "stuck": only one not fired
  -- recently (or that failed since it was fired) may be fired again.
  last_fired_at         timestamptz,
  payment_id            uuid REFERENCES payments(id) ON DELETE RESTRICT,

  CONSTRAINT chk_refund_settled_shape CHECK ((processed_at IS NULL) = (payment_id IS NULL)),
  CONSTRAINT chk_refund_amount_positive CHECK (refund_amount_cents > 0)
);

-- =============================================
-- TOURNAMENT RESCHEDULES (#592)
-- From the first paid registration a tournament's dates are locked
-- (guard_tournament_paid_fields). An organizer can ask to move them instead of
-- cancelling:
--   1. The organizer files a request: new dates and a reason.
--   2. A platform admin approves or rejects it (review_tournament_reschedule,
--      006). Approval moves the tournament in the same transaction and opens a
--      choice for every player confirmed at that moment.
--   3. Each of those players keeps their place on the new dates or takes a full
--      refund (choose_reschedule_option, 006) until choice_deadline. No answer
--      keeps the place. A refund withdraws the registration and queues a
--      refunds row (reason 'tournament_rescheduled') that the refund sweep
--      fires like a cancellation refund.
-- Dates only: venue country and state stay locked, so the timezone never
-- changes. The new start is in the future at the venue and at most 6 months
-- after the original start. The choice closes 7 days after approval, or at the
-- new start if sooner. The registration deadline, an early close and every fee
-- tier's valid_until move by the same number of days as the start date.
-- Approval is refused while organizer money has left or is leaving, and a
-- pending request or an open choice blocks payouts ('reschedule_pending').
-- =============================================
CREATE TYPE reschedule_choice AS ENUM ('keep', 'refund');

CREATE TABLE tournament_reschedule_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id     uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  requested_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  reason            text NOT NULL,
  old_start_date    date NOT NULL,
  old_end_date      date NOT NULL,
  new_start_date    date NOT NULL,
  new_end_date      date NOT NULL,
  status            approval_status NOT NULL DEFAULT 'pending',
  reviewed_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at       timestamptz,
  rejection_reason  text,
  choice_deadline   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_reschedule_reason CHECK (btrim(reason) <> ''),
  CONSTRAINT chk_reschedule_new_dates_order CHECK (new_end_date >= new_start_date),
  CONSTRAINT chk_reschedule_old_dates_order CHECK (old_end_date >= old_start_date),
  CONSTRAINT chk_reschedule_moves
    CHECK (new_start_date <> old_start_date OR new_end_date <> old_end_date),
  CONSTRAINT chk_reschedule_reviewed_at
    CHECK (reviewed_at IS NULL OR reviewed_at >= created_at),
  CONSTRAINT chk_reschedule_review_shape
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT chk_reschedule_choice_deadline
    CHECK ((status = 'approved') = (choice_deadline IS NOT NULL)),
  CONSTRAINT chk_reschedule_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_reschedule_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL)
);

COMMENT ON TABLE tournament_reschedule_requests IS
  'An organizer''s request to move a paid tournament''s dates (#592). Approval (review_tournament_reschedule) moves the tournament and opens a keep-or-refund choice for each confirmed player until choice_deadline.';

CREATE TABLE tournament_reschedule_choices (
  request_id       uuid NOT NULL REFERENCES tournament_reschedule_requests(id) ON DELETE CASCADE,
  registration_id  uuid NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
  choice           reschedule_choice,
  chosen_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  chosen_at        timestamptz,
  refund_id        uuid REFERENCES refunds(id) ON DELETE RESTRICT,
  PRIMARY KEY (request_id, registration_id),

  CONSTRAINT chk_reschedule_choice_shape
    CHECK ((choice IS NULL) = (chosen_at IS NULL)),
  CONSTRAINT chk_reschedule_choice_refund
    CHECK ((choice IS NOT DISTINCT FROM 'refund') = (refund_id IS NOT NULL)),
  CONSTRAINT chk_reschedule_choice_chosen_by
    CHECK (chosen_by IS NULL OR chosen_at IS NOT NULL)
);

COMMENT ON TABLE tournament_reschedule_choices IS
  'One row per player confirmed when a reschedule was approved (#592). choice NULL = no answer yet, which counts as keep once the deadline passes.';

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
  CONSTRAINT chk_payout_reviewed_at      CHECK (reviewed_at IS NULL OR reviewed_at >= created_at),
  CONSTRAINT chk_payout_early_shape      CHECK (kind <> 'early' OR (reason IS NOT NULL AND request_seq BETWEEN 1 AND 2)),
  CONSTRAINT chk_payout_auto_shape       CHECK (kind <> 'automatic' OR (approval = 'approved' AND request_seq IS NULL)),
  CONSTRAINT chk_payout_paid_shape       CHECK (status <> 'paid' OR (payment_id IS NOT NULL AND settled_amount_cents IS NOT NULL)),
  -- Two-way status checks (#953). An automatic payout is approved without a
  -- review, so reviewed_at is set exactly for a reviewed early payout.
  CONSTRAINT chk_payout_review_shape
    CHECK ((kind = 'early' AND approval <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_payout_rejection_reason
    CHECK ((approval = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_payout_payment
    CHECK ((status = 'paid') = (payment_id IS NOT NULL)),
  CONSTRAINT chk_payout_failure_reason
    CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  CONSTRAINT chk_payout_processed_at
    CHECK ((status IN ('paid', 'failed')) = (processed_at IS NOT NULL)),
  -- Only a failed payout is superseded, or one CHIP reported paid after its
  -- retry was queued (#1004); a reason is given exactly on early payouts, and
  -- the settled amount is set exactly on paid rows (#992).
  CONSTRAINT chk_payout_superseded_failed
    CHECK (superseded_by IS NULL OR status IN ('failed', 'paid')),
  CONSTRAINT chk_payout_reason
    CHECK ((kind = 'early') = (reason IS NOT NULL)),
  CONSTRAINT chk_payout_settled_amount
    CHECK ((status = 'paid') = (settled_amount_cents IS NOT NULL)),
  CONSTRAINT chk_payout_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL)
);

-- =============================================
-- PRIZE FUNDER CONTACTS
-- Where each funder's payment link is sent (#523). One row per funder a
-- platform-distributed tournament's prizes name, matched on the funder name
-- (case- and space-insensitive): funder_key, generated from the name, is part
-- of the primary key (#955). Written whole by set_prize_funder_contacts, which
-- upserts on the key.
--
-- Deliberately NOT inside tournaments.prizes: that document is readable by
-- anyone once the tournament is listed (the "Public can view published
-- tournaments" policy), and a sponsor's email address is not public.
-- =============================================
CREATE TABLE prize_funder_contacts (
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  funder_name   varchar(255) NOT NULL,
  funder_email  varchar(255) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  funder_key    varchar(255) GENERATED ALWAYS AS (lower(btrim(funder_name))) STORED NOT NULL,
  PRIMARY KEY (tournament_id, funder_key),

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
  chip_purchase_id    varchar(255),           -- CHIP purchase id
  checkout_url        text,                   -- forwarded to the funder
  payment_method      varchar(50),
  payment_id          uuid REFERENCES payments(id) ON DELETE RESTRICT,
  paid_at             timestamptz,
  cancelled_at        timestamptz,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_prize_funding_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_prize_funding_email
    CHECK (funder_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  CONSTRAINT chk_prize_funding_paid_shape
    CHECK ((status = 'paid') = (payment_id IS NOT NULL AND paid_at IS NOT NULL)),
  CONSTRAINT chk_prize_funding_funder_name CHECK (btrim(funder_name) <> '')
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
-- player_id stays the winner; payee_player_id / payee_reason (#718) record whose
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
  -- The winner. SET NULL keeps the money record if the player is deleted;
  -- an award with no winner can't be sent (claim_prize_award_send).
  player_id                uuid REFERENCES player_profiles(id) ON DELETE SET NULL,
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
  payee_player_id          uuid REFERENCES player_profiles(id) ON DELETE SET NULL,
  payee_reason             prize_payee_reason,
  -- Set by forfeit_expired_prize_awards (006) when an approved award was still
  -- unclaimed at prize_claim_deadline (#668, #610). Reusing 'failed' keeps
  -- every rule that already treats a failed award as terminal and unreserved
  -- (the reservation sums, the live-award index, the retry and send lists), so
  -- its money counts as the pool's residual for the funders.
  forfeited_at             timestamptz,

  CONSTRAINT chk_prize_award_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_prize_award_reviewed_at     CHECK (reviewed_at IS NULL OR reviewed_at >= created_at),
  CONSTRAINT chk_prize_award_paid_shape      CHECK (status <> 'paid' OR (payment_id IS NOT NULL AND settled_amount_cents IS NOT NULL)),
  -- Nothing moves before an admin has approved it.
  CONSTRAINT chk_prize_award_moves_approved  CHECK (status = 'pending' OR approval = 'approved'),
  CONSTRAINT chk_prize_award_withdrawn_shape CHECK (
    withdrawn_at IS NULL
    OR (approval = 'rejected' AND reviewed_at IS NULL AND rejection_reason IS NULL)
  ),
  CONSTRAINT chk_prize_award_withdrawn_by CHECK (
    withdrawn_by IS NULL OR withdrawn_at IS NOT NULL
  ),
  CONSTRAINT chk_prize_award_forfeited_shape CHECK (
    forfeited_at IS NULL
    OR (
      approval = 'approved'
      AND status = 'failed'
      AND payment_id IS NULL
      AND chip_send_instruction_id IS NULL
    )
  ),
  -- Two-way status checks (#953). A withdrawn award is rejected with no
  -- reviewer and no reason.
  CONSTRAINT chk_prize_award_review_shape
    CHECK ((approval <> 'pending' AND withdrawn_at IS NULL) = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_prize_award_rejection_reason
    CHECK ((approval = 'rejected' AND withdrawn_at IS NULL) = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_prize_award_payment
    CHECK ((status = 'paid') = (payment_id IS NOT NULL)),
  CONSTRAINT chk_prize_award_failure_reason
    CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  CONSTRAINT chk_prize_award_settled_amount
    CHECK ((status = 'paid') = (settled_amount_cents IS NOT NULL)),
  -- A payee or bank account comes with the reason it was chosen. One-way: both
  -- are ON DELETE SET NULL.
  CONSTRAINT chk_prize_award_payee_reason
    CHECK ((payee_player_id IS NULL AND bank_account_id IS NULL) OR payee_reason IS NOT NULL),
  CONSTRAINT chk_prize_award_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL)
);

COMMENT ON COLUMN prize_awards.payee_player_id IS
  'Whose bank account the award was sent to, snapshotted with bank_account_id when the send is claimed: the winner, or a minor winner''s guardian.';

COMMENT ON COLUMN prize_awards.payee_reason IS
  'Why the award went to that account: winner (their own) or guardian_of_minor.';

COMMENT ON COLUMN prize_awards.forfeited_at IS
  'Set by forfeit_expired_prize_awards when an approved award was still unclaimed three months after the tournament ended (#668, #610). The award is failed and its money is residual for the funders.';
-- =============================================
-- PRIZE RETURNS (#610)
-- Organizer Agreement clause 9: prize pool money that isn't awarded goes back
-- to the funders, pro rata to what each paid in: a prize with no eligible
-- winner, a forfeit, anything paid in beyond the declared prizes, and the whole
-- pool when the tournament is cancelled. One row per funder purchase per
-- return: the share refunded against one paid prize_fundings row. Queued in
-- the database (queue_prize_pool_return, 006), refunded by the app (a CHIP
-- Collect partial refund of that purchase), settled by settle_prize_return:
-- the same four phases as a cancellation refund (docs/wiki/refund-flow.md).
-- A return CHIP refuses is left for an admin, who can record one made outside
-- the app (record_manual_prize_return).
-- =============================================
CREATE TYPE prize_return_reason AS ENUM ('tournament_cancelled', 'not_awarded');

CREATE TABLE prize_returns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id    uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  prize_funding_id uuid NOT NULL REFERENCES prize_fundings(id) ON DELETE RESTRICT,
  amount_cents     integer NOT NULL,
  reason           prize_return_reason NOT NULL,
  queued_at        timestamptz NOT NULL DEFAULT now(),
  last_fired_at    timestamptz,
  failed_at        timestamptz,
  chip_refund_id   varchar(255),
  payment_id       uuid REFERENCES payments(id) ON DELETE RESTRICT,
  processed_at     timestamptz,
  recorded_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  manual_reference text,

  CONSTRAINT chk_prize_return_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_prize_return_settled_shape CHECK ((processed_at IS NULL) = (payment_id IS NULL)),
  CONSTRAINT chk_prize_return_manual_shape CHECK (
    manual_reference IS NULL OR (processed_at IS NOT NULL AND btrim(manual_reference) <> '')
  ),
  CONSTRAINT chk_prize_return_recorded_by
    CHECK (recorded_by IS NULL OR manual_reference IS NOT NULL)
);

COMMENT ON TABLE prize_returns IS
  'Prize pool money going back to a funder (#610): one row per paid prize_fundings purchase per return, refunded through CHIP Collect and booked as a type=prize_return payment.';
COMMENT ON COLUMN prize_returns.last_fired_at IS
  'When the app last asked CHIP to refund this share (claim_prize_return_fire). Tells a return awaiting its webhook apart from a stuck one, as refunds.last_fired_at does.';
COMMENT ON COLUMN prize_returns.manual_reference IS
  'Set when an admin recorded a return made outside the app (record_manual_prize_return): the transfer reference.';

-- =============================================
-- CHARGEBACKS (#916)
-- A payer disputed a payment with their card issuer or e-wallet, and CHIP
-- pulled the money back out of the Collect balance (payment.charged_back; a
-- dispute the merchant wins sends payment.chargeback_reversed). One row per
-- CHIP Payment, idempotent on its id.
--
--   * The organizer bears the loss (Organizer Agreement sections 8 and 12). A
--     chargeback on a registration is booked like a refund of the lines it
--     covers: a type='chargeback' payments row per line with the line's gross,
--     platform fee and net. If the organizer has already been paid,
--     net_payout_cents goes negative: the repayable shortfall, which later
--     revenue on the tournament nets against.
--   * An open chargeback on a registration blocks payouts
--     (tournament_payout_block_reason 'chargeback_open') until it is reversed
--     or an admin closes it as lost. CHIP sends no event when a dispute is
--     lost.
--   * The registration stays confirmed: a chargeback isn't a refund.
--   * A chargeback on a sponsor's prize_funding payment reduces what the pool
--     counts as funded, and that funder's share is left out of any later
--     return.
--
-- A chargeback matches its purchase (a checkout attempt or a prize_fundings
-- row) through CHIP's related_to. On an attempt, the amount must equal either
-- all of the attempt's paid lines not refunded or charged back, or exactly one
-- of them (the earliest). Anything else is recorded, open, so it blocks
-- payouts and alerts admins, but books nothing. A reversal sets the chargeback
-- 'reversed' and its ledger rows to 'failed' (with paid_at cleared).
-- =============================================
CREATE TYPE chargeback_status AS ENUM ('open', 'reversed', 'lost');

CREATE TABLE chargebacks (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chip_payment_id          varchar(255) NOT NULL UNIQUE,
  reversal_chip_payment_id varchar(255) UNIQUE,
  chip_purchase_id         varchar(255) NOT NULL,
  tournament_id            uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  checkout_attempt_id      uuid REFERENCES checkout_attempts(id) ON DELETE RESTRICT,
  prize_funding_id         uuid REFERENCES prize_fundings(id) ON DELETE RESTRICT,
  amount_cents             integer NOT NULL,
  payment_method           varchar(50),
  status                   chargeback_status NOT NULL DEFAULT 'open',
  opened_at                timestamptz NOT NULL DEFAULT now(),
  resolved_at              timestamptz,
  resolved_by              uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT chk_chargeback_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_chargeback_one_purchase
    CHECK ((checkout_attempt_id IS NULL) <> (prize_funding_id IS NULL)),
  CONSTRAINT chk_chargeback_resolved_shape
    CHECK ((status = 'open') = (resolved_at IS NULL)),
  CONSTRAINT chk_chargeback_resolved_by
    CHECK (resolved_by IS NULL OR resolved_at IS NOT NULL)
);

COMMENT ON TABLE chargebacks IS
  'A payer''s dispute that CHIP charged back (#916): one row per CHIP Payment, booked as type=chargeback payments rows linked by payments.chargeback_id.';

ALTER TABLE payments
  ADD CONSTRAINT payments_chargeback_id_fkey
    FOREIGN KEY (chargeback_id) REFERENCES chargebacks(id) ON DELETE RESTRICT;

-- =============================================
-- TOURNAMENT WINNERS (#831)
-- The winners of every tournament that declares prizes, whoever pays them and
-- whether or not they carry money (trophies, medals, certificates, a category
-- with places but no amounts). One row per winner of a declared prize: a
-- category's place, or a special prize by name with place NULL. Ties are
-- several rows for one prize; the same player can't hold one prize twice
-- (uniq_tournament_winner, 002). No money moves and nothing is reviewed, so the
-- rows live apart from prize_awards, which every money function reads.
--
-- A platform-distributed prize WITH money is never stored here: its winners are
-- its prize_awards rows (enter_prize_award, approved by an admin), and
-- record_tournament_winner refuses it, so each prize has exactly one source of
-- winners and the results can never disagree with what was paid.
--
-- Written only by record_tournament_winner and remove_tournament_winner (003).
-- Results are final 30 days after the last day of play at the venue. player_id
-- cascades: a deleted player takes their results with them, as it takes the
-- player's other personal data.
-- =============================================
CREATE TABLE tournament_winners (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  category      varchar(255) NOT NULL,
  place         varchar(50),
  player_id     uuid NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  entered_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  entered_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE tournament_winners IS
  'Winners of declared prizes that move no money through MY Chess Tour (#831). A platform-distributed money prize''s winners are its prize_awards rows instead. Written only by record_tournament_winner and remove_tournament_winner.';

-- Winner reminder emails (#832): which reminder went out for which tournament.
--   first   the day after the last day of play
--   second  7 or more days after the first, if the winners are still missing
-- Then no more. Written only by claim_winner_reminders (003), which records a
-- reminder before it is sent, so a rerun never sends it twice. Service role
-- only.
CREATE TYPE winner_reminder_stage AS ENUM ('first', 'second');

CREATE TABLE winner_reminders (
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  stage         winner_reminder_stage NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tournament_id, stage)
);

COMMENT ON TABLE winner_reminders IS
  'Winner reminder emails sent to organizers (#832), one row per tournament and stage. Written only by claim_winner_reminders.';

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
-- BUG REPORTS
-- In-app bug reports (#616). Each one is filed as a GitHub issue on the
-- PUBLIC repo, so the issue never carries who sent it. This row is the private
-- half: the reporter (so support can follow up) and the report itself, saved
-- BEFORE GitHub is called so a failed filing loses nothing.
--
-- github_issue_number is NULL until the issue exists. A row still without one
-- and with filing_error set is a report support files by hand.
-- user_id is NULL for a signed-out reporter, and after account deletion.
-- path, viewport, user_agent, app_version and sentry_event_id are the
-- technical details sent with the report (#956). Never an IP address.
--
-- Written only by the server (POST /api/v1/feedback, service role).
-- =============================================
CREATE TABLE bug_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid REFERENCES users(id) ON DELETE SET NULL,
  description         text NOT NULL,
  details             text,
  github_issue_number integer,
  filed_at            timestamptz,
  filing_error        text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  path                text,
  viewport            text,
  user_agent          text,
  app_version         text,
  sentry_event_id     text,

  CONSTRAINT chk_bug_report_description CHECK (description ~ '[^[:space:]]'),
  CONSTRAINT chk_bug_report_filed CHECK ((github_issue_number IS NULL) = (filed_at IS NULL)),
  CONSTRAINT chk_bug_report_filing_error
    CHECK (filing_error IS NULL OR github_issue_number IS NULL)
);

-- =============================================
-- TOURNAMENT PAYOUT SUMMARY
-- Computed on demand from the payments ledger.
-- Every amount is read straight from the per-payment ledger columns
-- (gross_amount_cents / platform_fee_cents / net_amount_cents) rather than
-- re-derived from tournaments.commission_rate, so the figures always match
-- what was actually charged and split at payment time.
--   net_revenue = organizer's portion (net of platform fee, refunds AND
--                 chargebacks on registrations, #916)
--   net_payout  = net_revenue - payouts already executed + adjustments (money
--                 the organizer paid back, #991). Negative after a chargeback
--                 on a tournament already paid out: the repayable shortfall.
--   prize_pool_balance = prize money paid in - prize money charged back -
--                        prize money paid out - prize money returned to
--                        funders (#610)
--
-- A view can only gain columns at the end, so the prize return, chargeback
-- and adjustment totals come last.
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
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_registration_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS registration_fee_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_registration_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_refunded_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS refunded_fee_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_refunded_cents,
    SUM(CASE WHEN type = 'prize_funding' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_funding_cents,
    SUM(CASE WHEN type = 'player_prize' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prizes_cents,
    SUM(CASE WHEN type = 'organizer_payout' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_payouts_cents,
    SUM(CASE WHEN type = 'prize_return' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_returned_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN gross_amount_cents ELSE 0 END
    ) AS total_charged_back_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN platform_fee_cents ELSE 0 END
    ) AS charged_back_fee_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NOT NULL
        THEN net_amount_cents ELSE 0 END
    ) AS net_charged_back_cents,
    SUM(CASE WHEN type = 'chargeback' AND status = 'paid' AND registration_id IS NULL
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_charged_back_cents,
    SUM(CASE WHEN type = 'adjustment' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_adjustment_cents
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
  total_registration_cents - total_refunded_cents - total_charged_back_cents
    AS net_collected_cents,
  registration_fee_cents - refunded_fee_cents - charged_back_fee_cents
    AS effective_platform_fee_cents,
  net_registration_cents - net_refunded_cents - net_charged_back_cents
    AS net_revenue_cents,
  (net_registration_cents - net_refunded_cents - net_charged_back_cents)
    - total_payouts_cents + total_adjustment_cents AS net_payout_cents,
  total_prize_funding_cents - total_prize_charged_back_cents
    - total_prizes_cents - total_prize_returned_cents
    AS prize_pool_balance_cents,
  total_prize_returned_cents,
  total_charged_back_cents,
  total_prize_charged_back_cents,
  total_adjustment_cents
FROM payment_totals;
