-- =============================================================================
-- users (#1076)
-- An account on the platform (#1000). id is the Supabase Auth user id, so
-- deleting the auth user deletes the row; a person who plays is a players
-- row. The password lives in Supabase Auth.
--
-- profile_claim_requested_at is when the person last asked for an old profile
-- (request_profile_claim, 0072), whether or not one matched: the settings page
-- shows that date and nothing else (#1263).
--
-- canonical_email is created here, ahead of the table, not in
-- 0009_users_functions.sql: users.email_canonical is generated from it, so it
-- must exist when the table does. It can't be dropped while that column uses
-- it, and replacing its body doesn't recompute stored values: a change to the
-- rule needs `UPDATE users SET email = email` afterwards.
-- =============================================================================

CREATE TYPE app_locale AS ENUM ('en', 'ms');

-- The mailbox an address reaches (#286), so test@gmail.com, test+123@gmail.com
-- and t.e.s.t@googlemail.com count as one:
--   - lower-cased and trimmed
--   - a "+tag" sub-address dropped, on every domain (Gmail, Outlook, iCloud,
--     Fastmail, Proton and Google Workspace all deliver it to the base address)
--   - for gmail.com / googlemail.com only: dots dropped, and googlemail.com
--     read as gmail.com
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

CREATE TABLE users (
  id              uuid NOT NULL,
  email           varchar(255) NOT NULL,
  email_canonical varchar(255) GENERATED ALWAYS AS (canonical_email(email)) STORED,
  locale          app_locale NOT NULL DEFAULT 'en',
  verified_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  closed_at       timestamptz,
  profile_claim_requested_at timestamptz,

  CONSTRAINT users_pkey PRIMARY KEY (id),
  CONSTRAINT users_id_fkey FOREIGN KEY (id)
    REFERENCES auth.users(id) ON DELETE CASCADE,
  -- lower_users_email (0010) lower-cases email on every write (#992); this
  -- backs it if the trigger is ever bypassed.
  CONSTRAINT chk_users_email_lower CHECK (email = lower(email)),
  -- An account that has paid is closed, not deleted, 30 days after deleted_at
  -- (purge_account, #1050): an empty shell for its payment records.
  CONSTRAINT chk_users_closed_is_deleted
    CHECK (closed_at IS NULL OR deleted_at IS NOT NULL)
);

-- One account per address and per mailbox (#286), deactivated accounts
-- included. Deleting an account sets deleted_at: the account is deactivated,
-- keeps its address, and comes back if its owner signs in again
-- (reactivate_account_on_sign_in, 0009; #1051). The purge deletes the auth user, and so this
-- row, 30 days after deleted_at; only then can the address sign up again.
CREATE UNIQUE INDEX uq_users_email
  ON users (email);
CREATE UNIQUE INDEX uq_users_email_canonical
  ON users (email_canonical);
