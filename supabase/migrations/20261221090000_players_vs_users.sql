-- =============================================
-- PLAYERS VS USERS (#1000)
-- =============================================
-- users holds only accounts registered on the platform; a person who plays is
-- a player_profiles row. A dependent is a player row with no account
-- (user_id NULL), linked to the guardian's account through guardianships.
--
-- users:
--   - id is the Supabase Auth id (FK to auth.users, ON DELETE CASCADE).
--     auth_user_id and the #504/#505 indirection are gone: app_user_id() is
--     the caller's auth.uid() when an account row exists.
--   - account_type, first_name, last_name and contact_email are gone, with
--     the managed-account CHECKs. email is always set.
-- player_profiles:
--   - id is its own uuid, always random: a player who signs up gets a fresh
--     one too, so code never mistakes a user id for a player id.
--   - user_id is the account the player signed in with (UNIQUE, NULL for a
--     dependent). Deleting the account deletes the player row, as deleting a
--     users row did before.
--   - first_name / last_name (not blank) and contact_email (dependents only)
--     move here from users.
--   - An OKU card sits under players/<player id>/oku/.
-- Person columns now name the player, renamed to say so:
--   registrations.player_id, guardianships.dependent_player_id,
--   account_claims.dependent_player_id, sensitive_data_consents.player_id,
--   player_bank_accounts.player_id, prize_awards.player_id,
--   prize_awards.payee_player_id, tournament_winners.player_id.
-- Actor columns stay on users: payer_user_id, every *_by, guardian_user_id,
-- memberships, roles, helper_invitations.player_user_id (the inviting
-- account), audit_logs.changed_by and payments.user_id (the account whose
-- money a ledger row is: the payer of an entry, the payee of a prize).
--
-- Pre-launch: no account exists anywhere yet (staging is reset, production
-- has never been pushed), so nothing is migrated. The guard below refuses to
-- run against a database that holds people.
-- =============================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users) OR EXISTS (SELECT 1 FROM player_profiles) THEN
    RAISE EXCEPTION 'players vs users (#1000) expects a database with no accounts; reset it first';
  END IF;
END $$;

-- Functions whose arguments or results change are dropped and recreated
-- below. can_act_for and has_sensitive_data_consent take a player id now;
-- CASCADE drops the policies built on them, which are recreated at the end.
DROP FUNCTION can_act_for(uuid) CASCADE;
DROP FUNCTION has_sensitive_data_consent(uuid, sensitive_data_category) CASCADE;
DROP POLICY "Users can view own account audit logs" ON audit_logs;
DROP POLICY "Guardian and dependent can view their guardianship" ON guardianships;
DROP TRIGGER guard_identity_columns ON users;
DROP FUNCTION guard_users_identity_columns();
DROP FUNCTION self_managed_minor(uuid);
DROP FUNCTION assert_participant_not_self_managed_minor(uuid);
DROP FUNCTION assert_payer_acts_for(uuid, uuid);
DROP FUNCTION create_account_claim(uuid, uuid, text, text);
DROP FUNCTION cancel_account_claim(uuid, uuid);
DROP FUNCTION revoke_dependent(uuid, uuid);
DROP FUNCTION claim_guardianship_age_out_notices(integer, integer);
DROP FUNCTION end_aged_out_minor_guardianships(integer);
DROP FUNCTION record_sensitive_data_consent(uuid, sensitive_data_category, boolean, varchar, uuid);
DROP FUNCTION set_player_bank_account(uuid, varchar, varchar, varchar, varchar, uuid);
DROP FUNCTION prize_payees(uuid[]);
DROP FUNCTION create_registration_with_payment(uuid, uuid, varchar, integer, uuid);
DROP FUNCTION expire_stale_pending_payments(interval, uuid, uuid, uuid);
DROP FUNCTION enter_prize_award(uuid, uuid, text, text, integer, uuid);
DROP FUNCTION record_tournament_winner(uuid, text, text, uuid, uuid);

-- =============================================
-- users: the account
-- =============================================
ALTER TABLE users
  DROP CONSTRAINT chk_users_email_required,
  DROP CONSTRAINT chk_users_managed_has_no_login,
  DROP CONSTRAINT chk_users_contact_email_managed_only,
  DROP COLUMN auth_user_id,
  DROP COLUMN account_type,
  DROP COLUMN first_name,
  DROP COLUMN last_name,
  DROP COLUMN contact_email,
  ALTER COLUMN id DROP DEFAULT,
  ALTER COLUMN email SET NOT NULL,
  ADD CONSTRAINT users_id_fkey
    FOREIGN KEY (id) REFERENCES auth.users (id) ON DELETE CASCADE;

DROP TYPE account_type;

-- =============================================
-- player_profiles: the person
-- =============================================
ALTER TABLE player_profiles
  DROP CONSTRAINT player_profiles_pkey,
  DROP CONSTRAINT player_profiles_user_id_fkey,
  DROP CONSTRAINT chk_oku_document_path_own_folder;

ALTER TABLE player_profiles
  ADD COLUMN id            uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN first_name    varchar(255) NOT NULL,
  ADD COLUMN last_name     varchar(255) NOT NULL,
  ADD COLUMN contact_email varchar(255),
  ALTER COLUMN user_id DROP NOT NULL,
  ADD CONSTRAINT player_profiles_pkey PRIMARY KEY (id),
  ADD CONSTRAINT player_profiles_user_id_key UNIQUE (user_id),
  ADD CONSTRAINT player_profiles_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  ADD CONSTRAINT chk_player_name_not_blank
    CHECK (btrim(first_name) <> '' AND btrim(last_name) <> ''),
  -- An address to reach a dependent who has no login (#712). Never a sign-in
  -- identity: a player with an account is reached at users.email.
  ADD CONSTRAINT chk_player_contact_email_dependent_only
    CHECK (contact_email IS NULL OR user_id IS NULL),
  ADD CONSTRAINT chk_player_contact_email_lower
    CHECK (contact_email = lower(contact_email)),
  ADD CONSTRAINT chk_oku_document_path_own_folder
    CHECK (oku_document_path IS NULL
           OR oku_document_path ~ ('^players/' || id::text || '/oku/[^/]+$'));

-- Audited by its own id now.
DROP TRIGGER audit_trail ON player_profiles;
CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON player_profiles
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- =============================================
-- Person columns name the player
-- =============================================
ALTER TABLE registrations RENAME COLUMN user_id TO player_id;
ALTER TABLE registrations
  DROP CONSTRAINT registrations_user_id_fkey,
  ADD CONSTRAINT registrations_player_id_fkey
    FOREIGN KEY (player_id) REFERENCES player_profiles (id) ON DELETE SET NULL;
ALTER TABLE registrations
  RENAME CONSTRAINT registrations_user_id_tournament_id_key
  TO registrations_player_id_tournament_id_key;
ALTER INDEX idx_registrations_user RENAME TO idx_registrations_player;

ALTER TABLE guardianships RENAME COLUMN dependent_user_id TO dependent_player_id;
ALTER TABLE guardianships
  DROP CONSTRAINT chk_guardianship_not_self,
  DROP CONSTRAINT guardianships_dependent_user_id_fkey,
  ADD CONSTRAINT guardianships_dependent_player_id_fkey
    FOREIGN KEY (dependent_player_id) REFERENCES player_profiles (id) ON DELETE RESTRICT;

ALTER TABLE account_claims RENAME COLUMN dependent_user_id TO dependent_player_id;
ALTER TABLE account_claims
  DROP CONSTRAINT chk_account_claim_not_self,
  DROP CONSTRAINT account_claims_dependent_user_id_fkey,
  ADD CONSTRAINT account_claims_dependent_player_id_fkey
    FOREIGN KEY (dependent_player_id) REFERENCES player_profiles (id) ON DELETE RESTRICT;

ALTER TABLE sensitive_data_consents RENAME COLUMN user_id TO player_id;
ALTER TABLE sensitive_data_consents
  DROP CONSTRAINT chk_consent_granted_by_not_subject,
  DROP CONSTRAINT sensitive_data_consents_user_id_fkey,
  ADD CONSTRAINT sensitive_data_consents_player_id_fkey
    FOREIGN KEY (player_id) REFERENCES player_profiles (id) ON DELETE CASCADE;

ALTER TABLE player_bank_accounts RENAME COLUMN user_id TO player_id;
ALTER TABLE player_bank_accounts
  DROP CONSTRAINT chk_player_bank_account_entered_by_other,
  DROP CONSTRAINT player_bank_accounts_user_id_fkey,
  ADD CONSTRAINT player_bank_accounts_player_id_fkey
    FOREIGN KEY (player_id) REFERENCES player_profiles (id) ON DELETE CASCADE;

ALTER TABLE prize_awards RENAME COLUMN user_id TO player_id;
ALTER TABLE prize_awards RENAME COLUMN payee_user_id TO payee_player_id;
ALTER TABLE prize_awards
  DROP CONSTRAINT prize_awards_user_id_fkey,
  DROP CONSTRAINT prize_awards_payee_user_id_fkey,
  DROP CONSTRAINT chk_prize_award_payee_reason,
  ADD CONSTRAINT prize_awards_player_id_fkey
    FOREIGN KEY (player_id) REFERENCES player_profiles (id) ON DELETE SET NULL,
  ADD CONSTRAINT prize_awards_payee_player_id_fkey
    FOREIGN KEY (payee_player_id) REFERENCES player_profiles (id) ON DELETE SET NULL,
  ADD CONSTRAINT chk_prize_award_payee_reason
    CHECK ((payee_player_id IS NULL AND bank_account_id IS NULL) OR payee_reason IS NOT NULL);
ALTER INDEX idx_prize_awards_user RENAME TO idx_prize_awards_player;

ALTER TABLE tournament_winners RENAME COLUMN user_id TO player_id;
ALTER TABLE tournament_winners
  DROP CONSTRAINT tournament_winners_user_id_fkey,
  ADD CONSTRAINT tournament_winners_player_id_fkey
    FOREIGN KEY (player_id) REFERENCES player_profiles (id) ON DELETE CASCADE;
ALTER INDEX idx_tournament_winners_user RENAME TO idx_tournament_winners_player;

-- =============================================
-- Functions
-- =============================================

CREATE OR REPLACE FUNCTION app_user_id()
RETURNS uuid AS $$
  SELECT id FROM public.users WHERE id = auth.uid();
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION app_player_id()
RETURNS uuid AS $$
  SELECT id FROM public.player_profiles WHERE user_id = auth.uid();
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION can_act_for(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT p_player_id = app_player_id()
      OR EXISTS (SELECT 1 FROM guardianships g
                 WHERE g.guardian_user_id = app_user_id()
                   AND g.dependent_player_id = p_player_id
                   AND g.status = 'active');
$$;

CREATE OR REPLACE FUNCTION has_sensitive_data_consent(
  p_player_id uuid,
  p_category sensitive_data_category
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT granted
      FROM sensitive_data_consents
      WHERE player_id = p_player_id AND category = p_category
      ORDER BY id DESC
      LIMIT 1
  ), false);
$$;

CREATE OR REPLACE FUNCTION self_managed_minor(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM player_profiles p
    WHERE p.id = p_player_id
      AND p.user_id IS NOT NULL
      AND p.date_of_birth >
          ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date
  );
$$;

CREATE OR REPLACE FUNCTION assert_participant_not_self_managed_minor(p_player_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF self_managed_minor(p_player_id) THEN
    RAISE EXCEPTION 'UNDER_18: a self-managed account holder under 18 can''t register; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION assert_payer_acts_for(
  p_payer_user_id   uuid,
  p_participant_id  uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_basis guardianship_basis;
BEGIN
  IF EXISTS (
    SELECT 1 FROM player_profiles
    WHERE id = p_participant_id AND user_id = p_payer_user_id
  ) THEN
    RETURN;
  END IF;

  SELECT basis INTO v_basis
  FROM guardianships
  WHERE guardian_user_id = p_payer_user_id
    AND dependent_player_id = p_participant_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_GUARDIAN: the payer can''t register this participant'
      USING ERRCODE = '42501';
  END IF;

  IF minor_guardianship_aged_out(
       v_basis,
       (SELECT date_of_birth FROM player_profiles WHERE id = p_participant_id)
     ) THEN
    RAISE EXCEPTION 'AGED_OUT: the participant has turned 18, so their guardian can no longer register them'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION accept_helper_invitation(
  p_token_hash     text,
  p_helper_user_id uuid,
  p_terms_version  text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_inv          helper_invitations;
  v_helper       users;
  v_player       users;
  v_player_id    uuid;
  v_existing     guardianships;
  v_guardianship uuid;
BEGIN
  SELECT * INTO v_inv
  FROM helper_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: no invitation for this link'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status
      USING ERRCODE = 'P0001';
  END IF;
  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: this invitation expired at %', v_inv.expires_at
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_helper FROM users WHERE id = p_helper_user_id;
  IF NOT FOUND
     OR v_helper.deleted_at IS NOT NULL
     OR v_helper.email IS NULL
     OR canonical_email(v_helper.email) <> canonical_email(v_inv.email) THEN
    RAISE EXCEPTION 'INVITATION_WRONG_ACCOUNT: this invitation was sent to a different address'
      USING ERRCODE = '42501';
  END IF;

  IF v_helper.id = v_inv.player_user_id THEN
    RAISE EXCEPTION 'HELPER_SELF: you can''t be your own helper'
      USING ERRCODE = 'P0001';
  END IF;
  IF self_managed_minor((SELECT id FROM player_profiles WHERE user_id = v_helper.id)) THEN
    RAISE EXCEPTION 'HELPER_NOT_ELIGIBLE: a helper must hold their own account and be 18 or over'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM users WHERE id = v_inv.player_user_id;
  SELECT id INTO v_player_id FROM player_profiles WHERE user_id = v_inv.player_user_id;
  IF v_player.id IS NULL
     OR v_player.deleted_at IS NOT NULL
     OR v_player_id IS NULL THEN
    RAISE EXCEPTION 'HELPER_INVITE_NOT_ALLOWED: this player can no longer be helped through an invitation'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(btrim(p_terms_version), '') = '' THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: the helper must accept the Terms'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM users
  WHERE id IN (v_helper.id, v_inv.player_user_id)
  ORDER BY id
  FOR NO KEY UPDATE;

  SELECT * INTO v_existing
  FROM guardianships
  WHERE guardian_user_id = v_helper.id
    AND dependent_player_id = v_player_id
  FOR UPDATE;

  IF FOUND AND v_existing.status = 'active' THEN
    RAISE EXCEPTION 'HELPER_ALREADY_ACTIVE: you already help this player'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_player_id = v_player_id
      AND status = 'active'
      AND authorisation_method = 'player_invite'
  ) THEN
    RAISE EXCEPTION 'PLAYER_HAS_HELPER: this player already has a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_existing.id IS NOT NULL THEN
    UPDATE guardianships
    SET status               = 'active',
        revoked_at           = NULL,
        relationship         = v_inv.relationship,
        basis                = 'authorised',
        authorisation_method = 'player_invite',
        terms_version        = p_terms_version,
        terms_accepted_at    = now()
    WHERE id = v_existing.id;
    v_guardianship := v_existing.id;
  ELSE
    INSERT INTO guardianships (
      guardian_user_id, dependent_player_id, relationship, basis,
      authorisation_method, terms_version, terms_accepted_at
    ) VALUES (
      v_helper.id, v_player_id, v_inv.relationship, 'authorised',
      'player_invite', p_terms_version, now()
    )
    RETURNING id INTO v_guardianship;
  END IF;

  UPDATE helper_invitations
  SET status          = 'accepted',
      responded_at    = now(),
      responded_by    = v_helper.id,
      guardianship_id = v_guardianship
  WHERE id = v_inv.id;

  UPDATE helper_invitations
  SET status       = 'revoked',
      responded_at = now(),
      responded_by = NULL
  WHERE player_user_id = v_inv.player_user_id
    AND status = 'pending'
    AND id <> v_inv.id;

  RETURN jsonb_build_object(
    'invitation_id', v_inv.id,
    'guardianship_id', v_guardianship,
    'player_user_id', v_inv.player_user_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION anonymise_user_audit_logs(p_user_id uuid)
 RETURNS TABLE(snapshots_anonymised integer, changed_by_cleared integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  c_keep_users           constant text[] := ARRAY[
    'id', 'verified_at', 'terms_version', 'terms_accepted_at',
    'created_at', 'updated_at', 'deleted_at'
  ];
  c_keep_player_profiles constant text[] := ARRAY['id', 'user_id', 'created_at', 'updated_at'];
  -- The account number is already masked to its last 4 on the way in; the
  -- holder's name and the bank are what is left to strip.
  c_keep_player_bank     constant text[] := ARRAY[
    'id', 'player_id', 'status', 'is_active', 'verified_at', 'created_at', 'updated_at'
  ];
  -- The address is what identifies the invitee; token_hash is already masked
  -- and goes too.
  c_keep_invitations     constant text[] := ARRAY[
    'id', 'organization_id', 'role_id', 'role_scope', 'status', 'invited_by', 'created_at',
    'last_sent_at', 'expires_at', 'responded_at', 'responded_by'
  ];
  -- Guardianship tables (#965): ids, states and times survive. What goes is the
  -- address (a claim's is the player's, a helper invitation's the helper's),
  -- the token hash, and what the link says about the person: relationship,
  -- basis and authorisation method. A guardianship keeps the Terms version and
  -- time, the evidence of who accepted the Terms for a minor, as users does.
  c_keep_guardianships   constant text[] := ARRAY[
    'id', 'guardian_user_id', 'dependent_player_id', 'status', 'terms_version',
    'terms_accepted_at', 'created_at', 'revoked_at'
  ];
  c_keep_account_claims  constant text[] := ARRAY[
    'id', 'dependent_player_id', 'guardian_user_id', 'status', 'created_at',
    'expires_at', 'accepted_at', 'cancelled_at'
  ];
  c_keep_helper_invites  constant text[] := ARRAY[
    'id', 'player_user_id', 'status', 'created_at', 'last_sent_at', 'expires_at',
    'responded_at', 'responded_by', 'guardianship_id'
  ];
  c_financial            constant text[] := ARRAY[
    'payments', 'refunds', 'payouts', 'registrations', 'prize_awards', 'prize_fundings',
    'checkout_attempts'
  ];
  v_bank_rows            integer;
  v_invitation_rows      integer;
  v_guardianship_rows    integer;
  v_emails               text[];
  v_mailboxes            text[];
  v_players              text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  -- p_user_id is a deleted account, or a deleted player with no account (a
  -- dependent): the ids never collide, so one argument serves both.
  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM player_profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users or player_profiles row, or set deleted_at, before anonymising its audit history.';
  END IF;

  -- Every address the account has had, while the users snapshots still say.
  SELECT array_agg(DISTINCT lower(e.email)) INTO v_emails
  FROM (
    SELECT a.old_data ->> 'email' AS email
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT a.new_data ->> 'email'
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT u.email FROM users u WHERE u.id = p_user_id
  ) e
  WHERE e.email IS NOT NULL AND e.email <> '[anonymised]';

  -- The player rows the account held, found through the snapshots: the row
  -- itself is gone with the account (player_profiles.user_id cascades). For a
  -- dependent, the player is p_user_id itself.
  SELECT COALESCE(array_agg(DISTINCT a.record_id), '{}') INTO v_players
  FROM audit_logs a
  WHERE a.table_name = 'player_profiles'
    AND (   a.record_id = p_user_id::text
         OR p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id'));

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_users),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_users)
  WHERE a.table_name = 'users'
    AND a.record_id  = p_user_id::text
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_users)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_users));
  GET DIAGNOSTICS snapshots_anonymised = ROW_COUNT;

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_profiles),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_profiles)
  WHERE a.table_name = 'player_profiles'
    AND a.record_id  = ANY (v_players)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_player_profiles)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_player_profiles));
  GET DIAGNOSTICS v_bank_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_bank_rows;

  -- A player bank account's audit rows are keyed by the account's own id, so
  -- they are found by the owner recorded inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_player_bank),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_player_bank)
  WHERE a.table_name = 'player_bank_accounts'
    AND COALESCE(a.new_data, a.old_data) ->> 'player_id' = ANY (v_players)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_player_bank)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_player_bank));
  GET DIAGNOSTICS v_bank_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_bank_rows;

  -- Invitations addressed to the user, found by address (the email never
  -- changes on an invitation row, so either snapshot carries it).
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_invitations),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_invitations)
  WHERE a.table_name = 'organization_invitations'
    AND lower(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_emails)
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_invitations)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_invitations));
  GET DIAGNOSTICS v_invitation_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_invitation_rows;

  -- Guardianships and account claims they were either side of, found by the
  -- ids inside the snapshot.
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, k.keep),
      new_data = anonymise_jsonb_except(a.new_data, k.keep)
  FROM (VALUES ('guardianships', c_keep_guardianships),
               ('account_claims', c_keep_account_claims)) AS k(table_name, keep)
  WHERE a.table_name = k.table_name
    AND (   COALESCE(a.new_data, a.old_data) ->> 'guardian_user_id' = p_user_id::text
         OR COALESCE(a.new_data, a.old_data) ->> 'dependent_player_id' = ANY (v_players))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, k.keep)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, k.keep));
  GET DIAGNOSTICS v_guardianship_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_guardianship_rows;

  -- Helper invitations they sent, or that reached their mailbox at any address
  -- the account has had.
  SELECT array_agg(DISTINCT canonical_email(e)) INTO v_mailboxes FROM unnest(v_emails) AS e;
  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_helper_invites),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_helper_invites)
  WHERE a.table_name = 'helper_invitations'
    AND (   COALESCE(a.new_data, a.old_data) ->> 'player_user_id' = p_user_id::text
         OR canonical_email(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_mailboxes))
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_helper_invites)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_helper_invites));
  GET DIAGNOSTICS v_guardianship_rows = ROW_COUNT;
  snapshots_anonymised := snapshots_anonymised + v_guardianship_rows;

  UPDATE audit_logs
  SET changed_by = NULL
  WHERE changed_by = p_user_id
    AND table_name <> ALL (c_financial);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION audit_trigger_func()
RETURNS TRIGGER AS $$
DECLARE
  v_record_id  text;
  v_org_id     uuid;
  v_old        jsonb;
  v_new        jsonb;
  v_changed_by uuid;
  v_pk_col     text := COALESCE(TG_ARGV[0], 'id');
  v_claims     jsonb := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_headers    jsonb;
  v_actor      text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := row_to_json(OLD)::jsonb;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := row_to_json(NEW)::jsonb;
  END IF;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'registrations'
     AND (v_old - 'current_payment_id') = (v_new - 'current_payment_id') THEN
    RETURN NEW;
  END IF;

  v_record_id := COALESCE(v_new, v_old) ->> v_pk_col;

  v_old := redact_audit_snapshot(TG_TABLE_NAME, v_old);
  v_new := redact_audit_snapshot(TG_TABLE_NAME, v_new);

  IF TG_TABLE_NAME = 'organizations' THEN
    v_org_id := v_record_id::uuid;
  ELSIF TG_TABLE_NAME IN (
    'organization_memberships', 'tournaments', 'payments', 'payouts',
    'organization_bank_accounts', 'organization_documents', 'prize_awards',
    'organization_invitations'
  ) THEN
    v_org_id := (COALESCE(v_new, v_old) ->> 'organization_id')::uuid;
  ELSIF TG_TABLE_NAME IN (
    'registrations', 'prize_fundings', 'checkout_attempts', 'tournament_winners'
  ) THEN
    SELECT t.organization_id INTO v_org_id
    FROM tournaments t
    WHERE t.id = (COALESCE(v_new, v_old) ->> 'tournament_id')::uuid;
  ELSIF TG_TABLE_NAME = 'refunds' THEN
    SELECT t.organization_id INTO v_org_id
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = (COALESCE(v_new, v_old) ->> 'registration_id')::uuid;
  END IF;

  IF v_claims ->> 'role' = 'service_role' THEN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  END IF;

  SELECT u.id INTO v_changed_by
  FROM public.users u
  WHERE u.id = NULLIF(v_claims ->> 'sub', '')::uuid;

  IF v_changed_by IS NULL THEN
    v_actor := COALESCE(
      NULLIF(current_setting('app.audit_actor', true), ''),
      v_headers ->> 'x-audit-actor'
    );
    IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT u.id INTO v_changed_by FROM public.users u WHERE u.id = v_actor::uuid;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (table_name, record_id, action, changed_by, organization_id, context, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    v_record_id,
    TG_OP::audit_action,
    v_changed_by,
    v_org_id,
    left(COALESCE(
      NULLIF(current_setting('app.audit_context', true), ''),
      NULLIF(v_headers ->> 'x-audit-context', ''),
      'trigger'
    ), 100),
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'audit_trigger_func failed on % (%): % (SQLSTATE: %)', TG_TABLE_NAME, TG_OP, SQLERRM, SQLSTATE
      USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION cancel_account_claim(
  p_guardian_user_id  uuid,
  p_dependent_player_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  PERFORM 1 FROM guardianships
    WHERE guardian_user_id = p_guardian_user_id
      AND dependent_player_id = p_dependent_player_id
      AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEPENDENT_NOT_FOUND: no active dependent with that id on this account'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE account_claims
    SET status = 'cancelled', cancelled_at = now()
    WHERE dependent_player_id = p_dependent_player_id
      AND status = 'pending';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION choose_reschedule_option(p_registration_id uuid, p_actor_id uuid, p_choice reschedule_choice)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_choice        tournament_reschedule_choices;
  v_request       tournament_reschedule_requests;
  v_registration  registrations;
  v_status        tournament_status;
  v_amount        integer;
  v_refund_id     uuid;
  v_now           timestamptz := now();
BEGIN
  IF p_choice IS NULL THEN
    RAISE EXCEPTION 'a choice is required' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_choice
    FROM tournament_reschedule_choices c
    JOIN tournament_reschedule_requests q ON q.id = c.request_id
    WHERE c.registration_id = p_registration_id
      AND q.status = 'approved'
    ORDER BY q.reviewed_at DESC
    LIMIT 1
    FOR UPDATE OF c;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reschedule choice for registration %', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request FROM tournament_reschedule_requests WHERE id = v_choice.request_id;

  SELECT * INTO v_registration FROM registrations WHERE id = p_registration_id FOR UPDATE;

  IF p_actor_id IS NULL OR NOT (
    p_actor_id = (SELECT user_id FROM player_profiles WHERE id = v_registration.player_id)
    OR EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.guardian_user_id = p_actor_id
        AND g.dependent_player_id = v_registration.player_id
        AND g.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  IF v_choice.choice = 'refund' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: already_refunded' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.choice_deadline <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: deadline_passed' USING ERRCODE = 'P0001';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_registration.tournament_id;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_registration.status <> 'confirmed' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
  END IF;

  IF p_choice = 'refund' THEN
    SELECT p.gross_amount_cents INTO v_amount
      FROM payments p
      WHERE p.id = v_registration.current_payment_id
        AND p.type = 'registration'
        AND p.status = 'paid';

    IF v_amount IS NULL THEN
      RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO refunds (
      registration_id, refund_amount_cents, reason, requested_by, requested_at
    )
    VALUES (p_registration_id, v_amount, 'tournament_rescheduled', p_actor_id, v_now)
    ON CONFLICT (registration_id) DO NOTHING
    RETURNING id INTO v_refund_id;

    IF v_refund_id IS NULL THEN
      SELECT id INTO v_refund_id
        FROM refunds
        WHERE registration_id = p_registration_id;
    END IF;

    UPDATE registrations
      SET status = 'withdrawn',
          cancelled_at = v_now,
          cancellation_reason = 'rescheduled_refund'
      WHERE id = p_registration_id;
  END IF;

  UPDATE tournament_reschedule_choices
    SET choice = p_choice,
        chosen_by = p_actor_id,
        chosen_at = v_now,
        refund_id = v_refund_id
    WHERE request_id = v_choice.request_id
      AND registration_id = p_registration_id;

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'tournament_id', v_registration.tournament_id,
    'request_id', v_choice.request_id,
    'choice', p_choice,
    'refund_id', v_refund_id,
    'chosen_at', v_now
  );
END;
$function$;

CREATE OR REPLACE FUNCTION claim_guardianship_age_out_notices(
  p_notice_days integer,
  p_grace_days  integer
)
RETURNS TABLE (
  stage             guardianship_age_out_stage,
  guardianship_id   uuid,
  guardian_user_id  uuid,
  dependent_player_id uuid,
  turns_18_on       date,
  access_ends_on    date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
BEGIN
  IF p_notice_days IS NULL OR p_notice_days < 0 OR p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'notice and grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT g.id,
           g.guardian_user_id,
           g.dependent_player_id,
           (p.date_of_birth + interval '18 years')::date AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.id = g.dependent_player_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND (p.date_of_birth + interval '18 years')::date <= v_today + p_notice_days
  ),
  staged AS (
    SELECT d.*,
           CASE WHEN d.turns_18_on <= v_today THEN 'turned_18'
                ELSE 'upcoming' END::guardianship_age_out_stage AS stage
      FROM due d
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT s.id, s.stage FROM staged s
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id,
              guardianship_age_out_notices.stage
  )
  SELECT r.stage, s.id, s.guardian_user_id, s.dependent_player_id, s.turns_18_on,
         s.turns_18_on + p_grace_days
    FROM recorded r
    JOIN staged s ON s.id = r.guardianship_id AND s.stage = r.stage;
END;
$$;

CREATE OR REPLACE FUNCTION claim_prize_award_send(p_award_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_status        tournament_status;
  v_award         prize_awards;
  v_payee         record;
  v_bank_id       uuid;
BEGIN
  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RETURN 'not_claimable';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.processed_at IS NOT NULL
     OR v_award.approval <> 'approved'
     OR v_award.status <> 'pending' THEN
    RETURN 'not_claimable';
  END IF;

  IF v_status = 'cancelled' THEN
    RETURN 'tournament_cancelled';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
  ) THEN
    RETURN 'cancellation_pending';
  END IF;
  IF now() >= prize_claim_deadline(v_tournament_id) THEN
    RETURN 'claim_deadline_passed';
  END IF;
  IF v_award.player_id IS NULL THEN
    RETURN 'winner_missing';
  END IF;

  IF v_award.amount_cents > available_prize_pool_cents(v_tournament_id, p_award_id) THEN
    RETURN 'pool_insufficient';
  END IF;

  SELECT * INTO v_payee FROM prize_payees(ARRAY[v_award.player_id]);

  SELECT b.id INTO v_bank_id
    FROM player_bank_accounts b
    WHERE b.player_id = v_payee.payee_player_id
      AND b.is_active
      AND b.status = 'verified'
      AND b.chip_bank_account_id IS NOT NULL;
  IF v_bank_id IS NULL THEN
    RETURN 'bank_account_not_verified';
  END IF;

  UPDATE prize_awards
    SET status          = 'processing',
        bank_account_id = v_bank_id,
        payee_player_id = v_payee.payee_player_id,
        payee_reason    = v_payee.reason
    WHERE id = p_award_id;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION create_account_claim(
  p_guardian_user_id  uuid,
  p_dependent_player_id uuid,
  p_email             text,
  p_token_hash        text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_email   text := lower(btrim(p_email));
  v_player  player_profiles;
  v_claim   account_claims;
BEGIN
  PERFORM 1 FROM account_claims
    WHERE dependent_player_id = p_dependent_player_id
      AND status = 'pending'
    FOR UPDATE;

  PERFORM 1 FROM guardianships
    WHERE guardian_user_id = p_guardian_user_id
      AND dependent_player_id = p_dependent_player_id
      AND status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEPENDENT_NOT_FOUND: no active dependent with that id on this account'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM player_profiles WHERE id = p_dependent_player_id FOR UPDATE;
  IF v_player.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: only a dependent with no login of their own can be handed over'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_player.date_of_birth IS NULL
     OR v_player.date_of_birth > ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold their own account'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_email = '' OR strpos(v_email, '@') = 0 THEN
    RAISE EXCEPTION 'INVALID_EMAIL: an email address is required' USING ERRCODE = '22023';
  END IF;

  IF email_registered(v_email) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN: an account already uses this email'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE account_claims
    SET status = 'cancelled', cancelled_at = now()
    WHERE dependent_player_id = p_dependent_player_id
      AND status = 'pending';

  INSERT INTO account_claims (dependent_player_id, guardian_user_id, email, token_hash, expires_at)
    VALUES (p_dependent_player_id, p_guardian_user_id, v_email, p_token_hash, now() + interval '72 hours')
    RETURNING * INTO v_claim;

  RETURN jsonb_build_object(
    'claim_id',   v_claim.id,
    'email',      v_claim.email,
    'expires_at', v_claim.expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_dependent(p_guardian_user_id uuid, p_first_name text, p_last_name text, p_date_of_birth date, p_relationship guardianship_relationship, p_basis guardianship_basis, p_terms_version text, p_gender gender DEFAULT NULL::gender, p_nationality text DEFAULT NULL::text, p_contact_email text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today         date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_adult_cutoff  date := (v_today - interval '18 years')::date;
  v_first_name    text := btrim(p_first_name);
  v_last_name     text := btrim(p_last_name);
  v_nationality   text := NULLIF(btrim(p_nationality), '');
  v_contact_email text := NULLIF(lower(btrim(p_contact_email)), '');
  v_method        guardianship_authorisation_method;
  v_existing      record;
  v_dependent_id  uuid;
  v_guardianship  uuid;
BEGIN
  PERFORM 1
  FROM users
  WHERE id = p_guardian_user_id
    AND deleted_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GUARDIAN_NOT_ELIGIBLE: only a live account can add dependents'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(v_first_name, '') = '' OR coalesce(v_last_name, '') = '' THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: first and last name are required'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_date_of_birth IS NULL OR p_date_of_birth > v_today THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: a date of birth on or before today is required'
      USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(btrim(p_terms_version), '') = '' THEN
    RAISE EXCEPTION 'INVALID_DEPENDENT: the guardian must accept the Terms'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_basis = 'minor' THEN
    IF p_date_of_birth <= v_adult_cutoff THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis minor needs a dependent under 18'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_contact_email IS NOT NULL THEN
      RAISE EXCEPTION 'INVALID_DEPENDENT: only an adult dependent may have a contact email'
        USING ERRCODE = 'P0001';
    END IF;
    v_method := NULL;
  ELSE
    IF p_date_of_birth > v_adult_cutoff THEN
      RAISE EXCEPTION 'BASIS_AGE_MISMATCH: basis % needs a dependent aged 18 or over', p_basis
        USING ERRCODE = 'P0001';
    END IF;
    v_method := 'guardian_attestation';
  END IF;

  SELECT g.id AS guardianship_id, g.status, p.id AS dependent_id
  INTO v_existing
  FROM guardianships g
  JOIN player_profiles p ON p.id = g.dependent_player_id
  WHERE g.guardian_user_id = p_guardian_user_id
    AND p.user_id IS NULL
    AND lower(p.first_name) = lower(v_first_name)
    AND lower(p.last_name) = lower(v_last_name)
    AND p.date_of_birth = p_date_of_birth
    AND g.status IN ('active', 'revoked')
  ORDER BY (g.status = 'active') DESC, g.created_at
  LIMIT 1
  FOR UPDATE OF g;

  IF FOUND THEN
    IF v_existing.status = 'active' THEN
      RAISE EXCEPTION 'DEPENDENT_EXISTS: this dependent is already on your account'
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE guardianships
    SET status               = 'active',
        revoked_at           = NULL,
        relationship         = p_relationship,
        basis                = p_basis,
        authorisation_method = v_method,
        terms_version        = p_terms_version,
        terms_accepted_at    = now()
    WHERE id = v_existing.guardianship_id;

    UPDATE player_profiles
    SET contact_email = v_contact_email
    WHERE id = v_existing.dependent_id
      AND contact_email IS DISTINCT FROM v_contact_email;

    RETURN jsonb_build_object(
      'dependent_id', v_existing.dependent_id,
      'guardianship_id', v_existing.guardianship_id,
      'reactivated', true
    );
  END IF;

  INSERT INTO player_profiles (
    first_name, last_name, contact_email, date_of_birth, gender, nationality
  )
  VALUES (
    v_first_name, v_last_name, v_contact_email, p_date_of_birth, p_gender, v_nationality
  )
  RETURNING id INTO v_dependent_id;

  INSERT INTO guardianships (
    guardian_user_id, dependent_player_id, relationship, basis,
    terms_version, terms_accepted_at, authorisation_method
  ) VALUES (
    p_guardian_user_id, v_dependent_id, p_relationship, p_basis,
    p_terms_version, now(), v_method
  )
  RETURNING id INTO v_guardianship;

  RETURN jsonb_build_object(
    'dependent_id', v_dependent_id,
    'guardianship_id', v_guardianship,
    'reactivated', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION create_helper_invitation(p_player_user_id uuid, p_email text, p_relationship guardianship_relationship, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_email      text := lower(btrim(p_email));
  v_expires_at timestamptz := now() + interval '72 hours';
  v_player     users;
  v_player_id  uuid;
  v_id         uuid;
BEGIN
  SELECT * INTO v_player
  FROM users
  WHERE id = p_player_user_id
  FOR NO KEY UPDATE;

  SELECT id INTO v_player_id FROM player_profiles WHERE user_id = p_player_user_id;

  IF v_player.id IS NULL
     OR v_player_id IS NULL
     OR v_player.deleted_at IS NOT NULL
     OR self_managed_minor(v_player_id) THEN
    RAISE EXCEPTION 'HELPER_INVITE_NOT_ALLOWED: only a self-managed account aged 18 or over can invite a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE guardian_user_id = p_player_user_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'HELPER_HAS_DEPENDENTS: a player who acts for others can''t appoint a helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(v_email, '') = '' OR strpos(v_email, '@') < 2 THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: a valid email address is required'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_relationship = 'legal_guardian' THEN
    RAISE EXCEPTION 'INVALID_HELPER_INVITATION: a helper can''t be invited as a legal guardian'
      USING ERRCODE = 'P0001';
  END IF;

  IF canonical_email(v_email) = canonical_email(v_player.email) THEN
    RAISE EXCEPTION 'HELPER_SELF: you can''t invite yourself as your own helper'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships g
    JOIN users h ON h.id = g.guardian_user_id
    WHERE g.dependent_player_id = v_player_id
      AND g.status = 'active'
      AND h.deleted_at IS NULL
      AND h.email_canonical = canonical_email(v_email)
  ) THEN
    RAISE EXCEPTION 'HELPER_ALREADY_ACTIVE: this person already helps you'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_player_id = v_player_id
      AND status = 'active'
      AND authorisation_method = 'player_invite'
  ) THEN
    RAISE EXCEPTION 'PLAYER_HAS_HELPER: a player can have only one helper at a time'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE helper_invitations
  SET token_hash   = p_token_hash,
      relationship = p_relationship,
      last_sent_at = now(),
      expires_at   = v_expires_at
  WHERE player_user_id = p_player_user_id
    AND email = v_email
    AND status = 'pending'
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    INSERT INTO helper_invitations (
      player_user_id, email, relationship, token_hash, expires_at
    ) VALUES (
      p_player_user_id, v_email, p_relationship, p_token_hash, v_expires_at
    )
    RETURNING id INTO v_id;
  END IF;

  RETURN jsonb_build_object(
    'invitation_id', v_id,
    'email', v_email,
    'expires_at', v_expires_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION create_registration_with_payment(
  p_player_id      uuid,
  p_tournament_id  uuid,
  p_fee_tier       varchar(50),
  p_amount_cents   integer,
  p_payer_user_id  uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE player_id = p_player_id AND tournament_id = p_tournament_id
  ) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "registrations_player_id_tournament_id_key"'
      USING ERRCODE = 'unique_violation';
  END IF;

  v_result := start_checkout(
    coalesce(p_payer_user_id, (SELECT user_id FROM player_profiles WHERE id = p_player_id)),
    p_tournament_id,
    jsonb_build_array(jsonb_build_object(
      'player_id', p_player_id, 'fee_tier', p_fee_tier, 'amount_cents', p_amount_cents
    ))
  );

  RETURN jsonb_build_object(
    'registration_id', v_result -> 'items' -> 0 -> 'registration_id',
    'payment_id', v_result -> 'items' -> 0 -> 'payment_id',
    'checkout_attempt_id', v_result -> 'checkout_attempt_id'
  );
END;
$$;

CREATE OR REPLACE FUNCTION end_aged_out_minor_guardianships(p_grace_days integer)
RETURNS TABLE (
  guardianship_id   uuid,
  guardian_user_id  uuid,
  dependent_player_id uuid,
  turns_18_on       date
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_row   record;
BEGIN
  IF p_grace_days IS NULL OR p_grace_days < 0 THEN
    RAISE EXCEPTION 'grace days must be zero or more' USING ERRCODE = '22023';
  END IF;

  FOR v_row IN
    SELECT g.id, g.guardian_user_id, g.dependent_player_id,
           (p.date_of_birth + interval '18 years')::date AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.id = g.dependent_player_id
     WHERE g.status = 'active'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND (p.date_of_birth + interval '18 years')::date + p_grace_days <= v_today
     ORDER BY g.id
  LOOP
    PERFORM 1 FROM account_claims c
      WHERE c.dependent_player_id = v_row.dependent_player_id
        AND c.status = 'pending'
        AND c.expires_at > now()
      FOR UPDATE;
    CONTINUE WHEN FOUND;

    UPDATE guardianships g
       SET status = 'revoked', revoked_at = now()
     WHERE g.id = v_row.id AND g.status = 'active';
    CONTINUE WHEN NOT FOUND;

    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
      VALUES (v_row.id, 'ended')
      ON CONFLICT DO NOTHING;

    guardianship_id   := v_row.id;
    guardian_user_id  := v_row.guardian_user_id;
    dependent_player_id := v_row.dependent_player_id;
    turns_18_on       := v_row.turns_18_on;
    RETURN NEXT;
  END LOOP;

  RETURN QUERY
  WITH retry AS (
    SELECT g.id, g.guardian_user_id, g.dependent_player_id,
           (p.date_of_birth + interval '18 years')::date AS turns_18_on
      FROM guardianships g
      JOIN player_profiles p ON p.id = g.dependent_player_id
     WHERE g.status = 'revoked'
       AND g.basis = 'minor'
       AND p.date_of_birth IS NOT NULL
       AND (p.date_of_birth + interval '18 years')::date + p_grace_days <= v_today
       AND (g.revoked_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date
           >= (p.date_of_birth + interval '18 years')::date + p_grace_days
       AND NOT EXISTS (
         SELECT 1 FROM guardianship_age_out_notices n
          WHERE n.guardianship_id = g.id AND n.stage = 'ended'
       )
  ),
  recorded AS (
    INSERT INTO guardianship_age_out_notices (guardianship_id, stage)
    SELECT r.id, 'ended' FROM retry r
    ON CONFLICT DO NOTHING
    RETURNING guardianship_age_out_notices.guardianship_id
  )
  SELECT r.id, r.guardian_user_id, r.dependent_player_id, r.turns_18_on
    FROM recorded rec
    JOIN retry r ON r.id = rec.guardianship_id;
END;
$$;

CREATE OR REPLACE FUNCTION end_helper_guardianship(
  p_user_id         uuid,
  p_guardianship_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_g     guardianships;
  v_ended text;
BEGIN
  SELECT g.* INTO v_g
  FROM guardianships g
  JOIN player_profiles d ON d.id = g.dependent_player_id
  WHERE g.id = p_guardianship_id
    AND g.status = 'active'
    AND (
      g.guardian_user_id = p_user_id
      OR d.user_id = p_user_id
    )
  FOR UPDATE OF g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'HELPER_NOT_FOUND: no active helper relationship with that id for this account'
      USING ERRCODE = 'P0002';
  END IF;

  v_ended := CASE WHEN v_g.guardian_user_id = p_user_id THEN 'helper' ELSE 'player' END;

  UPDATE guardianships
  SET status = 'revoked', revoked_at = now()
  WHERE id = v_g.id;

  RETURN jsonb_build_object(
    'guardianship_id', v_g.id,
    'ended_by', v_ended,
    'guardian_user_id', v_g.guardian_user_id,
    'dependent_player_id', v_g.dependent_player_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION enforce_helper_guardian_exclusive()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_dependent_user   uuid;
  v_guardian_player  uuid;
BEGIN
  SELECT user_id INTO v_dependent_user
  FROM player_profiles
  WHERE id = NEW.dependent_player_id;

  IF v_dependent_user = NEW.guardian_user_id THEN
    RAISE EXCEPTION 'a player can''t act for themselves'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'active'
     AND OLD.guardian_user_id = NEW.guardian_user_id
     AND OLD.dependent_player_id = NEW.dependent_player_id
     AND OLD.authorisation_method IS NOT DISTINCT FROM NEW.authorisation_method THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM users
  WHERE id IN (NEW.guardian_user_id, v_dependent_user)
  ORDER BY id
  FOR NO KEY UPDATE;

  IF NEW.authorisation_method = 'player_invite' AND EXISTS (
    SELECT 1
    FROM guardianships
    WHERE guardian_user_id = v_dependent_user
      AND status = 'active'
      AND id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'HELPER_HAS_DEPENDENTS: a player who acts for others can''t appoint a helper'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT id INTO v_guardian_player
  FROM player_profiles
  WHERE user_id = NEW.guardian_user_id;

  IF EXISTS (
    SELECT 1
    FROM guardianships
    WHERE dependent_player_id = v_guardian_player
      AND status = 'active'
      AND authorisation_method = 'player_invite'
      AND id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'GUARDIAN_HAS_HELPER: a player who has a helper can''t act for others'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION enter_prize_award(
  p_tournament_id uuid,
  p_player_id     uuid,
  p_category      text,
  p_place         text,
  p_amount_cents  integer,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_declared   integer;
  v_committed  integer;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'amount_cents must be positive' USING ERRCODE = '22023';
  END IF;
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') <> 'platform' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;
  -- The final round is played on end_date, so results exist from that day on.
  IF (v_tournament.end_date::timestamp AT TIME ZONE v_tournament.timezone) > now() THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF now() >= prize_claim_deadline(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
  END IF;
  IF p_player_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.player_id = p_player_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  v_declared := declared_prize_amount_cents(v_tournament.prizes, v_category, v_place);
  IF v_declared IS NULL OR v_declared <= 0 THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.amount_cents), 0) INTO v_committed
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
      AND a.category = v_category
      AND a.place IS NOT DISTINCT FROM v_place
      AND a.approval <> 'rejected'
      AND a.status <> 'failed';

  IF v_committed + p_amount_cents > v_declared THEN
    RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_PRIZE: % cents requested, % cents of this prize is left',
      p_amount_cents, v_declared - v_committed
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO prize_awards (
    tournament_id, organization_id, player_id, category, place, amount_cents, entered_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, p_player_id, v_category, v_place,
    p_amount_cents, p_entered_by
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION expire_stale_pending_payments(
  p_ttl             interval,
  p_tournament_id   uuid DEFAULT NULL,
  p_registration_id uuid DEFAULT NULL,
  p_player_id       uuid DEFAULT NULL
)
RETURNS TABLE (registration_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH seed AS (
    SELECT r.id, p.checkout_attempt_id
    FROM registrations r
    LEFT JOIN payments p ON p.id = r.current_payment_id
    WHERE r.status = 'pending_payment'
      AND r.registered_at < now() - p_ttl
      AND (p_tournament_id   IS NULL OR r.tournament_id = p_tournament_id)
      AND (p_registration_id IS NULL OR r.id            = p_registration_id)
      AND (p_player_id       IS NULL OR r.player_id     = p_player_id)
  ),
  stale AS (
    SELECT r.id
    FROM registrations r
    WHERE r.status = 'pending_payment'
      AND r.registered_at < now() - p_ttl
      AND (
        r.id IN (SELECT s.id FROM seed s)
        OR r.current_payment_id IN (
          SELECT p.id
          FROM payments p
          WHERE p.checkout_attempt_id IN (
            SELECT s.checkout_attempt_id FROM seed s WHERE s.checkout_attempt_id IS NOT NULL
          )
        )
      )
    FOR UPDATE SKIP LOCKED
  )
  UPDATE registrations r
    SET status              = 'cancelled_payment',
        cancelled_at        = now(),
        cancellation_reason = 'payment_expired'
    FROM stale
    WHERE r.id = stale.id
    RETURNING r.id;
END;
$$;

CREATE OR REPLACE FUNCTION guard_withdrawn_registration()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'withdrawn'
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.current_payment_id IS DISTINCT FROM OLD.current_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_REGISTERED: participant % withdrew from this tournament with a refund', OLD.player_id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION handle_claimed_user_confirmed()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.users WHERE id = NEW.id) THEN
    RETURN NEW;
  END IF;

  PERFORM link_claimed_account(
    NEW.id, NEW.email, NEW.email_confirmed_at,
    NEW.raw_user_meta_data->>'claim_token_hash',
    NULLIF(NEW.raw_user_meta_data->>'terms_version', '')
  );
  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'handle_claimed_user_confirmed failed: % (SQLSTATE: %)', SQLERRM, SQLSTATE
      USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  v_terms_version varchar(20) := NULLIF(NEW.raw_user_meta_data->>'terms_version', '');
  v_date_of_birth date        := NULLIF(NEW.raw_user_meta_data->>'date_of_birth', '')::date;
  v_claim_hash    text        := NULLIF(NEW.raw_user_meta_data->>'claim_token_hash', '');
  v_locale        app_locale  := CASE
    WHEN NEW.raw_user_meta_data->>'locale' IN ('en', 'ms')
      THEN (NEW.raw_user_meta_data->>'locale')::app_locale
  END;
  v_claim_email   text;
BEGIN
  IF v_claim_hash IS NOT NULL THEN
    SELECT email INTO v_claim_email
      FROM account_claims
      WHERE token_hash = v_claim_hash
        AND status = 'pending'
        AND expires_at > now();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CLAIM_INVALID: this handover link is no longer valid'
        USING ERRCODE = 'P0001';
    END IF;
    IF canonical_email(NEW.email) IS DISTINCT FROM canonical_email(v_claim_email) THEN
      RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: the account must use the address the link was sent to'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.email_confirmed_at IS NOT NULL THEN
      PERFORM link_claimed_account(NEW.id, NEW.email, NEW.email_confirmed_at,
                                   v_claim_hash, v_terms_version);
      IF v_locale IS NOT NULL THEN
        UPDATE public.users SET locale = v_locale WHERE id = NEW.id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF v_date_of_birth >
     ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date THEN
    RAISE EXCEPTION 'UNDER_18: an account holder must be 18 or over; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.users (
    id, email, terms_version, terms_accepted_at, locale
  )
  VALUES (
    NEW.id,
    NEW.email,
    v_terms_version,
    CASE WHEN v_terms_version IS NULL THEN NULL ELSE now() END,
    COALESCE(v_locale, 'en')
  );

  INSERT INTO public.player_profiles (user_id, first_name, last_name, date_of_birth)
  VALUES (
    NEW.id,
    btrim(COALESCE(NEW.raw_user_meta_data->>'first_name', '')),
    btrim(COALESCE(NEW.raw_user_meta_data->>'last_name', '')),
    v_date_of_birth
  );

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'handle_new_user failed: % (SQLSTATE: %)', SQLERRM, SQLSTATE
      USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.link_claimed_account(p_auth_user_id uuid, p_email text, p_email_confirmed_at timestamp with time zone, p_token_hash text, p_terms_version character varying)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_claim  account_claims;
  v_player player_profiles;
BEGIN
  SELECT * INTO v_claim FROM account_claims WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_claim.status <> 'pending' OR v_claim.expires_at <= now() THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this handover link is no longer valid'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_UNVERIFIED: the account''s email must be verified'
      USING ERRCODE = 'P0001';
  END IF;
  IF canonical_email(p_email) IS DISTINCT FROM canonical_email(v_claim.email) THEN
    RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: the account must use the address the link was sent to'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM guardianships
    WHERE guardian_user_id = v_claim.guardian_user_id
      AND dependent_player_id = v_claim.dependent_player_id
      AND status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_INVALID: the guardian who started this handover no longer acts for this player'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_player FROM player_profiles WHERE id = v_claim.dependent_player_id FOR UPDATE;
  IF NOT FOUND OR v_player.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_INVALID: this record can''t be handed over any more'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_player.date_of_birth IS NULL
     OR v_player.date_of_birth > ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date THEN
    RAISE EXCEPTION 'UNDER_18: a player must be 18 or over to hold their own account'
      USING ERRCODE = 'P0001';
  END IF;

  IF email_registered(p_email) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN: an account already uses this email'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO users (id, email, terms_version, terms_accepted_at, verified_at)
  VALUES (
    p_auth_user_id,
    p_email,
    p_terms_version,
    CASE WHEN p_terms_version IS NULL THEN NULL ELSE now() END,
    now()
  );

  UPDATE player_profiles
    SET user_id       = p_auth_user_id,
        contact_email = NULL
    WHERE id = v_player.id;

  UPDATE guardianships
    SET status = 'claimed'
    WHERE dependent_player_id = v_player.id
      AND status = 'active';

  UPDATE account_claims
    SET status = 'accepted', accepted_at = now(), auth_user_id = p_auth_user_id
    WHERE id = v_claim.id;

  RETURN p_auth_user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION list_chargebacks(p_tournament_id uuid DEFAULT NULL)
RETURNS TABLE (
  id                   uuid,
  status               chargeback_status,
  kind                 text,
  tournament_id        uuid,
  tournament_name      text,
  organization_name    text,
  payer_name           text,
  player_names         text[],
  amount_cents         integer,
  booked_cents         integer,
  organizer_loss_cents integer,
  payment_method       text,
  opened_at            timestamptz,
  resolved_at          timestamptz,
  shortfall_cents      integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    cb.id,
    cb.status,
    CASE WHEN cb.checkout_attempt_id IS NOT NULL THEN 'registration' ELSE 'prize_funding' END,
    cb.tournament_id,
    t.name::text,
    o.name::text,
    COALESCE(
      f.funder_name::text,
      NULLIF(concat_ws(' ', payer.first_name, payer.last_name), '')
    ),
    COALESCE((
      SELECT array_agg(concat_ws(' ', u.first_name, u.last_name) ORDER BY p.created_at, p.id)
      FROM payments p
      JOIN registrations r ON r.id = p.registration_id
      JOIN player_profiles u ON u.id = r.player_id
      WHERE p.chargeback_id = cb.id
    ), '{}'),
    cb.amount_cents,
    COALESCE((SELECT SUM(p.gross_amount_cents) FROM payments p WHERE p.chargeback_id = cb.id), 0)::integer,
    COALESCE((
      SELECT SUM(p.net_amount_cents) FROM payments p
      WHERE p.chargeback_id = cb.id AND p.registration_id IS NOT NULL
    ), 0)::integer,
    cb.payment_method::text,
    cb.opened_at,
    cb.resolved_at,
    CASE
      WHEN cb.checkout_attempt_id IS NOT NULL THEN GREATEST(0, -COALESCE((
        SELECT SUM(s.net_payout_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = cb.tournament_id
      ), 0))::integer
      ELSE GREATEST(0, -COALESCE((
        SELECT pp.balance_cents FROM prize_pool_position(cb.tournament_id) pp
      ), 0))::integer
    END
  FROM chargebacks cb
  JOIN tournaments t ON t.id = cb.tournament_id
  LEFT JOIN organizations o ON o.id = t.organization_id
  LEFT JOIN prize_fundings f ON f.id = cb.prize_funding_id
  LEFT JOIN checkout_attempts a ON a.id = cb.checkout_attempt_id
  LEFT JOIN player_profiles payer ON payer.user_id = a.payer_user_id
  WHERE p_tournament_id IS NULL OR cb.tournament_id = p_tournament_id
  ORDER BY cb.status = 'open' DESC, cb.opened_at DESC, cb.id;
$$;

CREATE OR REPLACE FUNCTION list_global_permission_holders(p_permission varchar(50))
RETURNS TABLE (user_id uuid, email varchar(255), first_name varchar(255)) AS $$
  SELECT DISTINCT u.id, u.email, pp.first_name
  FROM user_global_roles ugr
  JOIN role_permissions rp ON rp.role_id = ugr.role_id
  JOIN permissions p ON p.id = rp.permission_id
  JOIN users u ON u.id = ugr.user_id
  LEFT JOIN player_profiles pp ON pp.user_id = u.id
  WHERE p.key = p_permission
    AND u.deleted_at IS NULL;
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  refund_id                 uuid,
  registration_id           uuid,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  amount_cents              integer,
  requested_at              timestamptz,
  last_fired_at             timestamptz,
  failed_at                 timestamptz,
  original_chip_purchase_id varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, rf.registration_id, t.id, t.name,
         NULLIF(trim(concat_ws(' ', up.first_name, up.last_name)), ''),
         u.email,
         rf.refund_amount_cents, rf.requested_at, rf.last_fired_at, rf.failed_at,
         a.chip_purchase_id
  FROM refunds rf
  JOIN registrations r ON r.id = rf.registration_id
  JOIN tournaments t   ON t.id = r.tournament_id
  LEFT JOIN payments p ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  LEFT JOIN payments cp ON cp.id = r.current_payment_id
  LEFT JOIN users u     ON u.id = cp.user_id
  LEFT JOIN player_profiles up ON up.user_id = u.id
  WHERE rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND refund_fire_due(rf.last_fired_at, p_min_age)
    AND (rf.last_fired_at IS NOT NULL OR rf.requested_at <= now() - p_min_age)
  ORDER BY rf.requested_at, rf.id;
$$;

CREATE OR REPLACE FUNCTION prize_payees(p_winners uuid[])
RETURNS TABLE (
  winner_player_id uuid,
  payee_player_id  uuid,
  reason           prize_payee_reason
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT w.id,
         COALESCE(g.guardian_player_id, w.id),
         CASE WHEN g.guardian_player_id IS NULL THEN 'winner'
              ELSE 'guardian_of_minor' END::prize_payee_reason
    FROM unnest(p_winners) AS w(id)
    LEFT JOIN LATERAL (
      SELECT gp.id AS guardian_player_id
        FROM guardianships gs
        JOIN users gu ON gu.id = gs.guardian_user_id AND gu.deleted_at IS NULL
        JOIN player_profiles gp ON gp.user_id = gs.guardian_user_id
        LEFT JOIN player_bank_accounts b
          ON b.player_id = gp.id AND b.is_active
       WHERE gs.dependent_player_id = w.id
         AND gs.status = 'active'
         AND gs.basis = 'minor'
       ORDER BY (b.status = 'verified') DESC NULLS LAST,
                (b.id IS NOT NULL) DESC,
                gs.created_at,
                gs.guardian_user_id
       LIMIT 1
    ) g ON true
   WHERE w.id IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION record_sensitive_data_consent(
  p_player_id   uuid,
  p_category    sensitive_data_category,
  p_granted     boolean,
  p_version     varchar(20) DEFAULT NULL,
  p_recorded_by uuid        DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_latest      sensitive_data_consents;
  v_recorded_by uuid;
  v_basis       guardianship_basis;
BEGIN
  -- A player whose account is deleted counts as gone.
  SELECT CASE WHEN p_recorded_by = p.user_id THEN NULL ELSE p_recorded_by END
    INTO v_recorded_by
    FROM player_profiles p
    WHERE p.id = p_player_id
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id AND u.deleted_at IS NOT NULL);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'player % not found', p_player_id USING ERRCODE = 'P0002';
  END IF;

  IF p_granted IS NULL THEN
    RAISE EXCEPTION 'p_granted is required' USING ERRCODE = '22023';
  END IF;

  IF p_granted AND p_version IS NULL THEN
    RAISE EXCEPTION 'a consent grant must name the version agreed to'
      USING ERRCODE = '22023';
  END IF;

  IF v_recorded_by IS NOT NULL THEN
    SELECT basis INTO v_basis
      FROM guardianships
      WHERE guardian_user_id = v_recorded_by
        AND dependent_player_id = p_player_id
        AND status = 'active'
      FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_GUARDIAN: only the player or someone acting for them can record their consent'
        USING ERRCODE = '42501';
    END IF;

    IF p_granted AND minor_guardianship_aged_out(
         v_basis,
         (SELECT date_of_birth FROM player_profiles WHERE id = p_player_id)
       ) THEN
      RAISE EXCEPTION 'AGED_OUT: the player has turned 18 and gives their own consent'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM 1 FROM player_profiles WHERE id = p_player_id FOR UPDATE;

  SELECT * INTO v_latest
    FROM sensitive_data_consents
    WHERE player_id = p_player_id AND category = p_category
    ORDER BY id DESC
    LIMIT 1;

  IF p_granted THEN
    IF FOUND AND v_latest.granted AND v_latest.version = p_version
       AND v_latest.granted_by IS NOT DISTINCT FROM v_recorded_by
       AND v_latest.on_behalf_basis IS NOT DISTINCT FROM v_basis THEN
      RETURN false;
    END IF;
  ELSIF NOT FOUND OR NOT v_latest.granted THEN
    RETURN false;
  END IF;

  INSERT INTO sensitive_data_consents
      (player_id, category, granted, version, granted_by, on_behalf_basis)
    VALUES (p_player_id, p_category, p_granted,
            CASE WHEN p_granted THEN p_version END,
            v_recorded_by, v_basis);

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION record_tournament_winner(
  p_tournament_id uuid,
  p_category      text,
  p_place         text,
  p_player_id     uuid,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_today      date;
  v_id         uuid;
BEGIN
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;

  v_today := (now() AT TIME ZONE v_tournament.timezone)::date;
  IF v_today < v_tournament.end_date THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF v_today > v_tournament.end_date + 30 THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  IF NOT is_declared_prize(v_tournament.prizes, v_category, v_place) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') = 'platform'
     AND COALESCE(declared_prize_amount_cents(v_tournament.prizes, v_category, v_place), 0) > 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: prize_paid_by_platform' USING ERRCODE = 'P0001';
  END IF;

  IF p_player_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.player_id = p_player_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO tournament_winners (tournament_id, category, place, player_id, entered_by)
  VALUES (p_tournament_id, v_category, v_place, p_player_id, p_entered_by)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION review_bank_account_name(
  p_bank_account_id uuid,
  p_reviewer_id     uuid,
  p_action          text,
  p_note            text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner      text;
  v_org_id     uuid;
  v_player_id    uuid;
  v_status     bank_account_status;
  v_is_active  boolean;
  v_note       text := NULLIF(btrim(p_note), '');
  v_new_status bank_account_status;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('confirm', 'reject') THEN
    RAISE EXCEPTION 'action must be confirm or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'NOTE_REQUIRED: say why the account is confirmed or rejected'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT 'organization', organization_id, NULL::uuid, status, is_active
    INTO v_owner, v_org_id, v_player_id, v_status, v_is_active
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND THEN
    SELECT 'player', NULL::uuid, player_id, status, is_active
      INTO v_owner, v_org_id, v_player_id, v_status, v_is_active
      FROM player_bank_accounts
      WHERE id = p_bank_account_id
      FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  IF v_status <> 'name_mismatch' THEN
    RAISE EXCEPTION 'NOT_UNDER_REVIEW: this account is %, not awaiting a name review', v_status
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_is_active THEN
    RAISE EXCEPTION 'SUPERSEDED: the owner has replaced this account since'
      USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE p_action WHEN 'confirm' THEN 'verified' ELSE 'rejected' END::bank_account_status;

  IF v_owner = 'organization' THEN
    UPDATE organization_bank_accounts
      SET status           = v_new_status,
          verified_at      = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
          name_reviewed_by = p_reviewer_id,
          name_reviewed_at = now(),
          name_review_note = v_note
      WHERE id = p_bank_account_id;
  ELSE
    UPDATE player_bank_accounts
      SET status           = v_new_status,
          verified_at      = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
          name_reviewed_by = p_reviewer_id,
          name_reviewed_at = now(),
          name_review_note = v_note
      WHERE id = p_bank_account_id;
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'owner',             v_owner,
    'organization_id',   v_org_id,
    'player_id',         v_player_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         v_is_active
  );
END;
$$;

CREATE OR REPLACE FUNCTION review_prize_award(
  p_award_id         uuid,
  p_reviewer_id      uuid,
  p_action           text,
  p_rejection_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id uuid;
  v_tournament    tournaments;
  v_award         prize_awards;
  v_position      record;
  v_available     integer;
  v_new_approval  approval_status;
  v_reviewed_at   timestamptz := now();
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND (p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '') THEN
    RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT tournament_id INTO v_tournament_id FROM prize_awards WHERE id = p_award_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = v_tournament_id FOR UPDATE;
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_WITHDRAWN: the organizer withdrew prize award %', p_award_id
      USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_ALREADY_REVIEWED: prize award % already reviewed', p_award_id
      USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    IF v_tournament.status = 'cancelled' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = v_tournament_id AND c.status = 'pending'
    ) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
    END IF;
    IF now() >= prize_claim_deadline(v_tournament_id) THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
    END IF;
    IF v_award.player_id IS NULL THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_missing' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_position FROM prize_pool_position(v_tournament_id);
    IF v_position.distribution <> 'platform' THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_position.fully_funded THEN
      RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: pool_not_funded' USING ERRCODE = 'P0001';
    END IF;

    v_available := available_prize_pool_cents(v_tournament_id, p_award_id);
    IF v_award.amount_cents > v_available THEN
      RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_POOL: % cents requested, % cents of the collected pool is uncommitted',
        v_award.amount_cents, v_available
        USING ERRCODE = 'P0001';
    END IF;

    v_new_approval := 'approved';
    UPDATE prize_awards
      SET approval    = v_new_approval,
          reviewed_by = p_reviewer_id,
          reviewed_at = v_reviewed_at
      WHERE id = p_award_id;
  ELSE
    v_new_approval := 'rejected';
    UPDATE prize_awards
      SET approval         = v_new_approval,
          reviewed_by      = p_reviewer_id,
          reviewed_at      = v_reviewed_at,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'player_id',       v_award.player_id,
    'amount_cents',    v_award.amount_cents,
    'approval',        v_new_approval,
    'reviewed_at',     v_reviewed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION revoke_dependent(
  p_guardian_user_id  uuid,
  p_dependent_player_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_today        date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_guardianship uuid;
  v_upcoming     jsonb;
BEGIN
  SELECT id INTO v_guardianship
  FROM guardianships
  WHERE guardian_user_id = p_guardian_user_id
    AND dependent_player_id = p_dependent_player_id
    AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEPENDENT_NOT_FOUND: no active dependent with that id on this account'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE player_id = p_dependent_player_id
      AND status = 'pending_payment'
  ) THEN
    RAISE EXCEPTION 'DEPENDENT_HAS_PENDING_PAYMENT: finish or abandon the dependent''s pending checkout first'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'registration_id', r.id,
           'tournament_id', t.id,
           'tournament_name', t.name,
           'start_date', t.start_date
         ) ORDER BY t.start_date, t.name), '[]'::jsonb)
  INTO v_upcoming
  FROM registrations r
  JOIN tournaments t ON t.id = r.tournament_id
  WHERE r.player_id = p_dependent_player_id
    AND r.status = 'confirmed'
    AND t.status <> 'cancelled'
    AND t.end_date >= v_today;

  UPDATE guardianships
  SET status = 'revoked',
      revoked_at = now()
  WHERE id = v_guardianship;

  RETURN jsonb_build_object(
    'guardianship_id', v_guardianship,
    'upcoming_registrations', v_upcoming
  );
END;
$$;

CREATE OR REPLACE FUNCTION set_player_bank_account(
  p_player_id      uuid,
  p_bank_code      varchar(11),
  p_bank_name      varchar(100),
  p_account_holder varchar(255),
  p_account_number varchar(50),
  p_entered_by     uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current    player_bank_accounts;
  v_row        player_bank_accounts;
  v_changed    boolean := true;
  v_entered_by uuid;
  v_clear      boolean := p_bank_code IS NULL AND p_bank_name IS NULL
                          AND p_account_holder IS NULL AND p_account_number IS NULL;
BEGIN
  -- A player whose account is deleted counts as gone.
  SELECT CASE WHEN p_entered_by = p.user_id THEN NULL ELSE p_entered_by END
    INTO v_entered_by
    FROM player_profiles p
    WHERE p.id = p_player_id
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id AND u.deleted_at IS NOT NULL);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'player % not found', p_player_id USING ERRCODE = 'P0002';
  END IF;

  IF v_entered_by IS NOT NULL THEN
    PERFORM 1 FROM guardianships
      WHERE guardian_user_id = v_entered_by
        AND dependent_player_id = p_player_id
        AND status = 'active'
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_GUARDIAN: only the player or someone acting for them can set their bank details'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM 1 FROM player_profiles WHERE id = p_player_id FOR UPDATE;

  SELECT * INTO v_current
    FROM player_bank_accounts
    WHERE player_id = p_player_id AND is_active;

  IF v_clear THEN
    UPDATE player_bank_accounts
      SET is_active = false
      WHERE player_id = p_player_id AND is_active;
    v_changed := FOUND;

    DELETE FROM player_bank_accounts b
      WHERE b.player_id = p_player_id
        AND NOT EXISTS (SELECT 1 FROM prize_awards a WHERE a.bank_account_id = b.id);

    UPDATE player_bank_accounts
      SET account_number = '****' || right(account_number, 4),
          redacted_at    = now()
      WHERE player_id = p_player_id AND redacted_at IS NULL;

    PERFORM record_sensitive_data_consent(p_player_id, 'financial', false, NULL, v_entered_by);
    RETURN jsonb_build_object('changed', v_changed, 'id', NULL);
  END IF;

  IF EXISTS (
    SELECT 1 FROM guardianships
    WHERE dependent_player_id = p_player_id AND status = 'active' AND basis = 'minor'
  ) THEN
    RAISE EXCEPTION 'MINOR_DEPENDENT: a minor''s prizes are paid to their guardian''s bank account'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT has_sensitive_data_consent(p_player_id, 'financial') THEN
    RAISE EXCEPTION 'CONSENT_REQUIRED: bank details need the player''s financial data consent'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_current.id IS NOT NULL
     AND v_current.bank_code      = p_bank_code
     AND v_current.bank_name      = p_bank_name
     AND v_current.account_holder = p_account_holder
     AND v_current.account_number = p_account_number
     AND v_current.entered_by IS NOT DISTINCT FROM v_entered_by
     AND v_current.status <> 'rejected'
  THEN
    v_changed := false;
    v_row     := v_current;
  ELSE
    UPDATE player_bank_accounts
      SET is_active = false
      WHERE player_id = p_player_id AND is_active;

    INSERT INTO player_bank_accounts (
      player_id, bank_name, bank_code, account_holder, account_number, entered_by
    ) VALUES (
      p_player_id, p_bank_name, p_bank_code, p_account_holder, p_account_number, v_entered_by
    )
    RETURNING * INTO v_row;
  END IF;

  RETURN jsonb_build_object(
    'changed',              v_changed,
    'id',                   v_row.id,
    'bank_name',            v_row.bank_name,
    'bank_code',            v_row.bank_code,
    'account_holder',       v_row.account_holder,
    'account_number_last4', right(v_row.account_number, 4),
    'status',               v_row.status,
    'rejection_reason',     v_row.rejection_reason,
    'verified_at',          v_row.verified_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION settle_bank_account_verification(
  p_bank_account_id      uuid,
  p_chip_bank_account_id bigint,
  p_verified             boolean,
  p_reason               text    DEFAULT NULL,
  p_bank_holder_name     text    DEFAULT NULL,
  p_name_matched         boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_default_reason CONSTANT text := 'The bank could not verify these account details.';
  v_owner       text;
  v_org_id      uuid;
  v_player_id     uuid;
  v_status      bank_account_status;
  v_is_active   boolean;
  v_bank_name   varchar(255);
  v_reviewed_at timestamptz;
  v_new_name    varchar(255) := left(NULLIF(btrim(p_bank_holder_name), ''), 255);
  v_reason      text := COALESCE(NULLIF(btrim(p_reason), ''), c_default_reason);
  v_new_status  bank_account_status;
BEGIN
  SELECT 'organization', organization_id, NULL::uuid, status, is_active,
         bank_holder_name, name_reviewed_at
    INTO v_owner, v_org_id, v_player_id, v_status, v_is_active, v_bank_name, v_reviewed_at
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND THEN
    SELECT 'player', NULL::uuid, player_id, status, is_active,
           bank_holder_name, name_reviewed_at
      INTO v_owner, v_org_id, v_player_id, v_status, v_is_active, v_bank_name, v_reviewed_at
      FROM player_bank_accounts
      WHERE id = p_bank_account_id
      FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    v_status = 'pending'
    OR (v_status = 'name_mismatch' AND v_bank_name IS NULL AND v_reviewed_at IS NULL
        AND p_verified AND v_new_name IS NOT NULL)
  ) THEN
    -- The verdict stands, but a holder name it was settled without is still
    -- worth keeping.
    IF v_bank_name IS NULL AND v_new_name IS NOT NULL THEN
      IF v_owner = 'organization' THEN
        UPDATE organization_bank_accounts SET bank_holder_name = v_new_name WHERE id = p_bank_account_id;
      ELSE
        UPDATE player_bank_accounts SET bank_holder_name = v_new_name WHERE id = p_bank_account_id;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'owner',             v_owner,
      'organization_id',   v_org_id,
      'player_id',         v_player_id,
      'already_processed', true,
      'verified',          v_status = 'verified',
      'status',            v_status,
      'is_active',         v_is_active
    );
  END IF;

  v_new_status := CASE
    WHEN NOT p_verified THEN 'rejected'
    WHEN p_name_matched THEN 'verified'
    ELSE 'name_mismatch'
  END::bank_account_status;

  IF v_owner = 'organization' THEN
    UPDATE organization_bank_accounts
      SET status               = v_new_status,
          verified_at          = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason     = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
          bank_holder_name     = COALESCE(v_new_name, bank_holder_name),
          chip_bank_account_id = COALESCE(p_chip_bank_account_id, chip_bank_account_id)
      WHERE id = p_bank_account_id;
  ELSE
    UPDATE player_bank_accounts
      SET status               = v_new_status,
          verified_at          = CASE WHEN v_new_status = 'verified' THEN now() END,
          rejection_reason     = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
          bank_holder_name     = COALESCE(v_new_name, bank_holder_name),
          chip_bank_account_id = COALESCE(p_chip_bank_account_id, chip_bank_account_id)
      WHERE id = p_bank_account_id;
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'owner',             v_owner,
    'organization_id',   v_org_id,
    'player_id',         v_player_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         v_is_active
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_prize_award(p_award_id uuid, p_chip_send_instruction_id bigint, p_paid boolean, p_amount_cents integer DEFAULT NULL::integer, p_receipt_url text DEFAULT NULL::text, p_failure_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_award       prize_awards;
  v_instruction bigint;
  v_settled     integer;
  v_payment_id  uuid;
  v_over_award  boolean := false;
BEGIN
  SELECT * INTO v_award FROM prize_awards WHERE id = p_award_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'award_id',          v_award.id,
      'tournament_id',     v_award.tournament_id,
      'already_processed', true,
      'settled',           true,
      'paid',              v_award.status = 'paid',
      'paid_after_failed', p_paid AND v_award.status = 'failed'
    );
  END IF;

  v_instruction := COALESCE(p_chip_send_instruction_id, v_award.chip_send_instruction_id);

  IF p_paid THEN
    IF v_instruction IS NULL THEN
      RAISE EXCEPTION 'prize award % settled as paid with no send instruction id', p_award_id
        USING ERRCODE = 'P0001';
    END IF;

    v_settled := COALESCE(p_amount_cents, v_award.amount_cents);
    IF v_settled <= 0 THEN
      RAISE EXCEPTION 'prize award % settled with a non-positive amount (%)', p_award_id, v_settled
        USING ERRCODE = 'P0001';
    END IF;

    v_over_award := v_settled > available_prize_pool_cents(v_award.tournament_id, p_award_id);

    INSERT INTO payments (
      type, tournament_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
      payment_method, status, paid_at
    ) VALUES (
      'player_prize', v_award.tournament_id,
      (SELECT user_id FROM player_profiles WHERE id = v_award.payee_player_id),
      v_award.organization_id,
      v_settled, 0, v_settled, 'MYR',
      'chip_send', 'paid', now()
    )
    RETURNING id INTO v_payment_id;

    UPDATE prize_awards
      SET status                   = 'paid',
          payment_id               = v_payment_id,
          settled_amount_cents     = v_settled,
          chip_send_instruction_id = v_instruction,
          chip_receipt_url         = COALESCE(p_receipt_url, chip_receipt_url),
          failure_reason           = NULL,
          processed_at             = now()
      WHERE id = p_award_id;
  ELSE
    UPDATE prize_awards
      SET status                   = 'failed',
          chip_send_instruction_id = v_instruction,
          failure_reason           = COALESCE(NULLIF(btrim(p_failure_reason), ''), 'send_instruction_failed'),
          processed_at             = now()
      WHERE id = p_award_id;
  END IF;

  RETURN jsonb_build_object(
    'award_id',          v_award.id,
    'tournament_id',     v_award.tournament_id,
    'already_processed', false,
    'settled',           true,
    'paid',              p_paid,
    'amount_cents',      v_settled,
    'over_award',        v_over_award
  );
END;
$function$;

CREATE OR REPLACE FUNCTION start_checkout(p_payer_user_id uuid, p_tournament_id uuid, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  c_max_items                constant integer := 10;
  v_item                     jsonb;
  v_player_id                uuid;
  v_fee_tier                 varchar(50);
  v_amount_cents             integer;
  v_player_ids               uuid[] := ARRAY[]::uuid[];
  v_max                      integer;
  v_commission_rate          numeric(5,2);
  v_organization_id          uuid;
  v_amounts                  record;
  v_reg                      registrations;
  v_superseded               uuid[];
  v_superseded_purchases     jsonb;
  v_attempt_id               uuid;
  v_registration_id          uuid;
  v_payment_id               uuid;
  v_total                    integer := 0;
  v_lines                    jsonb := '[]'::jsonb;
  v_taken                    integer;
BEGIN
  IF p_payer_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_CART: a payer is required' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > c_max_items THEN
    RAISE EXCEPTION 'INVALID_CART: between 1 and % participants are required', c_max_items
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_player_id    := (v_item ->> 'player_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;
    IF v_player_id IS NULL OR coalesce(v_fee_tier, '') = ''
       OR v_amount_cents IS NULL OR v_amount_cents < 0 THEN
      RAISE EXCEPTION 'INVALID_CART: every participant needs a player_id, a fee_tier and an amount_cents of 0 or more'
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT (v_fee_tier = ANY (enum_range(NULL::registration_fee_tier)::text[])) THEN
      RAISE EXCEPTION 'INVALID_CART: % is not a fee tier', v_fee_tier
        USING ERRCODE = 'P0001';
    END IF;
    IF v_player_id = ANY (v_player_ids) THEN
      RAISE EXCEPTION 'INVALID_CART: participant % is in the cart twice', v_player_id
        USING ERRCODE = 'P0001';
    END IF;
    v_player_ids := v_player_ids || v_player_id;
  END LOOP;

  SELECT max_participants, commission_rate, organization_id
  INTO v_max, v_commission_rate, v_organization_id
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF prize_pool_blocks_registration(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_POOL_NOT_FUNDED: registration opens once the prize pool is funded'
      USING ERRCODE = 'P0001';
  END IF;

  FOREACH v_player_id IN ARRAY v_player_ids LOOP
    PERFORM assert_participant_not_self_managed_minor(v_player_id);
    PERFORM assert_payer_acts_for(p_payer_user_id, v_player_id);
  END LOOP;

  SELECT array_agg(DISTINCT p.checkout_attempt_id) INTO v_superseded
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND r.player_id = ANY (v_player_ids)
    AND a.status = 'pending';

  IF v_superseded IS NOT NULL THEN
    PERFORM 1 FROM checkout_attempts
    WHERE id = ANY (v_superseded)
    ORDER BY id
    FOR UPDATE;
  END IF;

  FOR v_reg IN
    SELECT * FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = ANY (v_player_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_reg.status = 'confirmed' THEN
      RAISE EXCEPTION 'ALREADY_REGISTERED: participant % is already registered for this tournament', v_reg.player_id
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_superseded IS NOT NULL THEN
    WITH failed AS (
      UPDATE checkout_attempts
      SET status = 'failed'
      WHERE id = ANY (v_superseded)
        AND status = 'pending'
      RETURNING chip_purchase_id
    )
    SELECT coalesce(jsonb_agg(chip_purchase_id) FILTER (WHERE chip_purchase_id IS NOT NULL), '[]'::jsonb)
    INTO v_superseded_purchases
    FROM failed;

    UPDATE payments
    SET status = 'failed'
    WHERE checkout_attempt_id = ANY (v_superseded)
      AND status = 'pending';

    UPDATE registrations r
    SET status              = 'cancelled_payment',
        cancelled_at        = now(),
        cancellation_reason = 'checkout_superseded'
    FROM payments p
    WHERE p.id = r.current_payment_id
      AND p.checkout_attempt_id = ANY (v_superseded)
      AND r.status = 'pending_payment'
      AND (r.player_id IS NULL OR NOT (r.player_id = ANY (v_player_ids)));
  END IF;

  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament_id, p_payer_user_id, 0, now() + interval '10 minutes')
  RETURNING id INTO v_attempt_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_player_id    := (v_item ->> 'player_id')::uuid;
    v_fee_tier     := v_item ->> 'fee_tier';
    v_amount_cents := (v_item ->> 'amount_cents')::integer;

    SELECT * INTO v_amounts
    FROM compute_registration_amounts(v_amount_cents, v_commission_rate);

    SELECT id INTO v_registration_id
    FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = v_player_id;

    IF v_registration_id IS NULL THEN
      INSERT INTO registrations (player_id, tournament_id, fee_tier, status)
      VALUES (v_player_id, p_tournament_id, v_fee_tier::registration_fee_tier, 'pending_payment')
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET fee_tier            = v_fee_tier::registration_fee_tier,
          status              = 'pending_payment',
          registered_at       = now(),
          cancelled_at        = NULL,
          cancellation_reason = NULL
      WHERE id = v_registration_id;
    END IF;

    INSERT INTO payments (
      type, tournament_id, registration_id, user_id, organization_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents, fee_tier, currency, status,
      checkout_attempt_id
    ) VALUES (
      'registration', p_tournament_id, v_registration_id, p_payer_user_id, v_organization_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents,
      v_amounts.net_amount_cents, v_fee_tier::registration_fee_tier, 'MYR', 'pending',
      v_attempt_id
    )
    RETURNING id INTO v_payment_id;

    UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;

    v_total := v_total + v_amounts.gross_amount_cents;
    v_lines := v_lines || jsonb_build_object(
      'player_id', v_player_id,
      'registration_id', v_registration_id,
      'payment_id', v_payment_id,
      'fee_tier', v_fee_tier,
      'gross_amount_cents', v_amounts.gross_amount_cents
    );
  END LOOP;

  v_taken := count_taken_seats(p_tournament_id);
  IF v_taken > v_max THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_taken, v_max
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE checkout_attempts SET total_gross_cents = v_total WHERE id = v_attempt_id;

  RETURN jsonb_build_object(
    'checkout_attempt_id', v_attempt_id,
    'total_gross_cents', v_total,
    'superseded_purchase_ids', coalesce(v_superseded_purchases, '[]'::jsonb),
    'items', v_lines
  );
END;
$function$;

CREATE OR REPLACE FUNCTION start_new_payment_attempt(
  p_registration_id uuid,
  p_fee_tier        varchar(50),
  p_amount_cents    integer,
  p_payer_user_id   uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reg    registrations;
  v_result jsonb;
BEGIN
  SELECT * INTO v_reg FROM registrations WHERE id = p_registration_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration % not found', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  IF v_reg.status NOT IN ('pending_payment', 'failed_payment', 'cancelled_payment') THEN
    RAISE EXCEPTION 'registration % is not resumable (status %)', p_registration_id, v_reg.status
      USING ERRCODE = 'P0001';
  END IF;

  v_result := start_checkout(
    coalesce(p_payer_user_id, (SELECT user_id FROM player_profiles WHERE id = v_reg.player_id)),
    v_reg.tournament_id,
    jsonb_build_array(jsonb_build_object(
      'player_id', v_reg.player_id, 'fee_tier', p_fee_tier, 'amount_cents', p_amount_cents
    ))
  );

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'payment_id', v_result -> 'items' -> 0 -> 'payment_id',
    'checkout_attempt_id', v_result -> 'checkout_attempt_id'
  );
END;
$$;

CREATE OR REPLACE FUNCTION withdraw_prize_award(
  p_tournament_id uuid,
  p_award_id      uuid,
  p_withdrawn_by  uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_award        prize_awards;
  v_withdrawn_at timestamptz := now();
BEGIN
  PERFORM 1 FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_award FROM prize_awards
    WHERE id = p_award_id AND tournament_id = p_tournament_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize award % not found', p_award_id USING ERRCODE = 'P0002';
  END IF;

  IF v_award.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_WITHDRAWABLE: withdrawn' USING ERRCODE = 'P0001';
  END IF;
  IF v_award.approval <> 'pending' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_WITHDRAWABLE: %', v_award.approval USING ERRCODE = 'P0001';
  END IF;

  UPDATE prize_awards
    SET approval     = 'rejected',
        withdrawn_by = p_withdrawn_by,
        withdrawn_at = v_withdrawn_at
    WHERE id = p_award_id;

  RETURN jsonb_build_object(
    'id',              v_award.id,
    'tournament_id',   v_award.tournament_id,
    'organization_id', v_award.organization_id,
    'player_id',       v_award.player_id,
    'category',        v_award.category,
    'place',           v_award.place,
    'amount_cents',    v_award.amount_cents,
    'withdrawn_at',    v_withdrawn_at
  );
END;
$$;

-- =============================================
-- Privileges for the functions recreated above. A dropped function's grants
-- go with it, and a new one starts executable by PUBLIC and, through
-- Supabase's default privileges, by anon and authenticated.
-- can_act_for, app_player_id and has_sensitive_data_consent stay callable by
-- clients: RLS and storage policies evaluate them as the caller.
-- =============================================
REVOKE EXECUTE ON FUNCTION self_managed_minor(uuid)                        FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION assert_participant_not_self_managed_minor(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION assert_payer_acts_for(uuid, uuid)               FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION create_account_claim                            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cancel_account_claim                            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION revoke_dependent(uuid, uuid)                    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_guardianship_age_out_notices              FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION end_aged_out_minor_guardianships                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_sensitive_data_consent                   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION set_player_bank_account                         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_payees                                    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION create_registration_with_payment                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION expire_stale_pending_payments                   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION enter_prize_award                               FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_tournament_winner                        FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION self_managed_minor(uuid)                        TO service_role;
GRANT EXECUTE ON FUNCTION assert_participant_not_self_managed_minor(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION assert_payer_acts_for(uuid, uuid)               TO service_role;
GRANT EXECUTE ON FUNCTION create_account_claim                            TO service_role;
GRANT EXECUTE ON FUNCTION cancel_account_claim                            TO service_role;
GRANT EXECUTE ON FUNCTION revoke_dependent(uuid, uuid)                    TO service_role;
GRANT EXECUTE ON FUNCTION claim_guardianship_age_out_notices              TO service_role;
GRANT EXECUTE ON FUNCTION end_aged_out_minor_guardianships                TO service_role;
GRANT EXECUTE ON FUNCTION record_sensitive_data_consent                   TO service_role;
GRANT EXECUTE ON FUNCTION set_player_bank_account                         TO service_role;
GRANT EXECUTE ON FUNCTION prize_payees                                    TO service_role;
GRANT EXECUTE ON FUNCTION create_registration_with_payment                TO service_role;
GRANT EXECUTE ON FUNCTION expire_stale_pending_payments                   TO service_role;
GRANT EXECUTE ON FUNCTION enter_prize_award                               TO service_role;
GRANT EXECUTE ON FUNCTION record_tournament_winner                        TO service_role;

-- =============================================
-- Policies
-- =============================================
-- can_act_for(): the player, or a guardian or helper acting for them (#705).
-- Its argument is a player id; the caller is still app_user_id().
CREATE POLICY "Players can view own profile"
ON player_profiles FOR SELECT
USING (can_act_for(id));

CREATE POLICY "Players can view own registrations"
ON registrations FOR SELECT
USING (can_act_for(player_id));

-- payments.user_id is an account (the payer of an entry, the payee of a
-- prize). Its holder sees the row, and so does anyone acting for the player
-- that account belongs to, as can_act_for() on the user id allowed before.
CREATE POLICY "Players can view own payments"
ON payments FOR SELECT
USING (
  user_id = app_user_id()
  OR can_act_for((SELECT pp.id FROM player_profiles pp WHERE pp.user_id = payments.user_id))
);

CREATE POLICY "Payers can view own checkout attempts"
ON checkout_attempts FOR SELECT
USING (
  payer_user_id = app_user_id()
  OR can_act_for((SELECT pp.id FROM player_profiles pp
                  WHERE pp.user_id = checkout_attempts.payer_user_id))
);

CREATE POLICY "Players can view refunds of own registrations"
ON refunds FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.id = refunds.registration_id
      AND can_act_for(r.player_id)
  )
);

CREATE POLICY "Players can view own bank accounts"
ON player_bank_accounts FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Users can view own sensitive data consents"
ON sensitive_data_consents FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Winners can view own prize awards"
ON prize_awards FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Players can view reschedule choices of own registrations"
ON tournament_reschedule_choices FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.id = tournament_reschedule_choices.registration_id
      AND can_act_for(r.player_id)
  )
);

CREATE POLICY "Winners can view their own results"
ON tournament_winners FOR SELECT
USING (can_act_for(player_id));

-- SELF-ONLY BY DESIGN: a users row is keyed by the account id, a
-- player_profiles row by the player id. Deliberately not can_act_for(): change
-- history on a record is not automatically visible to someone acting on its
-- behalf.
CREATE POLICY "Users can view own account audit logs"
ON audit_logs FOR SELECT
USING (
  (table_name = 'users' AND record_id = app_user_id()::text)
  OR (table_name = 'player_profiles' AND record_id = app_player_id()::text)
);

-- The guardian, and the player if they have a login, can read the row.
CREATE POLICY "Guardian and dependent can view their guardianship"
ON guardianships FOR SELECT
USING (
  guardian_user_id = app_user_id()
  OR dependent_player_id = app_player_id()
);

-- =============================================
-- OKU documents: oku-documents/players/{player_id}/oku/{filename}
-- =============================================
-- The player, or someone acting for them, uploads the card once the player's
-- health-data consent is on record (#451, #717). The folder must be a uuid
-- before it is cast, so a malformed path is refused rather than raising.
CREATE POLICY "Players and those acting for them can upload an OKU document"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'oku-documents'
  AND (storage.foldername(name))[1] = 'players'
  AND CASE
        WHEN (storage.foldername(name))[2]
             ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN can_act_for(((storage.foldername(name))[2])::uuid)
             AND has_sensitive_data_consent(((storage.foldername(name))[2])::uuid, 'health')
        ELSE false
      END
);

CREATE POLICY "OKU documents readable by those acting for the player or admin"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'oku-documents'
  AND (
    CASE
      WHEN (storage.foldername(name))[1] = 'players'
           AND (storage.foldername(name))[2]
               ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN can_act_for(((storage.foldername(name))[2])::uuid)
      ELSE false
    END
    OR has_global_permission('platform.manage')
  )
);
