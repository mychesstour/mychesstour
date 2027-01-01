-- Fixtures shared by the SQL suites. run.sh loads this file before the suites;
-- it isn't a suite itself (the leading underscore keeps it out of the list).
--
-- Everything lives in the `test` schema, which is dropped and recreated on
-- every load, so nothing here is part of the application schema and the
-- function-privilege checks on `public` never see it.

DROP SCHEMA IF EXISTS test CASCADE;
CREATE SCHEMA test;
-- Suites call these after SET ROLE authenticated too. They are SECURITY
-- DEFINER so a fixture lookup doesn't depend on the role's RLS.
GRANT USAGE ON SCHEMA test TO PUBLIC;

-- Fills in what registering needs and signup doesn't ask for (#1199).
CREATE FUNCTION test.complete_profile(p_player_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE players SET gender = 'male', nationality = 'MY' WHERE id = p_player_id;
  UPDATE player_details
     SET id_type = 'passport', id_last4 = '0001',
         id_hash = encode(sha256(convert_to(p_player_id::text, 'UTF8')), 'hex')
   WHERE player_id = p_player_id;
$$;

-- An account, created the way signup creates one: an auth.users row, whose
-- trigger (handle_new_user) writes the users row (id = the auth id) and the
-- account holder's own players row, with their profile then completed.
-- Returns the account's id.
-- p_id picks the auth id; the player row always gets its own random id, so a
-- suite can't pass a user id where a player id belongs and still pass.
CREATE FUNCTION test.account(
  p_email      text,
  p_first_name text DEFAULT 'Test',
  p_last_name  text DEFAULT 'User',
  p_id         uuid DEFAULT gen_random_uuid(),
  p_dob        date DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (
    p_id,
    p_email,
    jsonb_strip_nulls(jsonb_build_object(
      'first_name', p_first_name,
      'last_name', p_last_name,
      'date_of_birth', COALESCE(p_dob, DATE '1990-01-01')
    ))
  );
  PERFORM test.complete_profile(id) FROM players WHERE user_id = p_id;
  RETURN p_id;
END;
$$;

-- The player row of an account.
CREATE FUNCTION test.player_of(p_user_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM players WHERE user_id = p_user_id;
$$;

-- A player id from either a player id or an account id: fixtures that build
-- a participant from an account pass it through here.
CREATE FUNCTION test.pid(p_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT id FROM players WHERE id = p_id),
    (SELECT id FROM players WHERE user_id = p_id)
  );
$$;

-- A player with no account (a dependent), with no guardianship yet, and its
-- player_details row (every player has one, #1083). Returns the player id.
CREATE FUNCTION test.dependent(
  p_first_name text DEFAULT 'Test',
  p_last_name  text DEFAULT 'Dependent',
  p_dob        date DEFAULT NULL
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH p AS (
    INSERT INTO players (first_name, last_name, gender, nationality)
    VALUES (p_first_name, p_last_name, 'male', 'MY')
    RETURNING id
  ), d AS (
    INSERT INTO player_details (player_id, date_of_birth, id_type, id_hash, id_last4)
    SELECT id, COALESCE(p_dob, (current_date - interval '10 years')::date), 'passport',
           encode(sha256(convert_to(id::text, 'UTF8')), 'hex'), '0001'
    FROM p
  )
  SELECT id FROM p;
$$;

-- What the app stores for an identity number (#1037): 64 hex characters, here
-- made from any text.
CREATE FUNCTION test.id_hash(p_number text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT encode(sha256(convert_to(p_number, 'UTF8')), 'hex');
$$;

-- create_dependent with a passport of its own for each call, for suites that
-- don't test identity documents.
CREATE FUNCTION test.create_dependent(
  p_guardian_user_id uuid,
  p_first_name       text,
  p_last_name        text,
  p_date_of_birth    date,
  p_relationship     guardianship_relationship,
  p_basis            guardianship_basis,
  p_terms_version    text,
  p_gender           gender DEFAULT NULL,
  p_nationality      text DEFAULT NULL,
  p_contact_email    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SET search_path = public
AS $$
  SELECT create_dependent(
    p_guardian_user_id, p_first_name, p_last_name, p_date_of_birth,
    p_relationship, p_basis, p_terms_version,
    'passport', test.id_hash(gen_random_uuid()::text), '0001',
    p_gender, p_nationality, p_contact_email
  );
$$;

-- A platform admin: an account holding the platform_admin role, which grants
-- every platform.* key. The admin functions check the actor they are given (#1002).
CREATE FUNCTION test.admin(
  p_email text DEFAULT 'admin+' || gen_random_uuid() || '@test.local'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := test.account(p_email, 'Platform', 'Admin');
BEGIN
  PERFORM test.grant(v_id, 'platform_admin');
  RETURN v_id;
END;
$$;

-- Gives an account a role: a global one (platform_admin) when p_org_id is
-- NULL, otherwise that role in the organization (owner, admin, member).
CREATE FUNCTION test.grant(p_user_id uuid, p_role text, p_org_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_org_id IS NULL THEN
    INSERT INTO user_global_roles (user_id, role_id)
    SELECT p_user_id, id FROM roles WHERE name = p_role AND scope = 'global'
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO organization_staff (organization_id, user_id, role_id)
    SELECT p_org_id, p_user_id, id FROM roles WHERE name = p_role AND scope = 'organization'
    ON CONFLICT (organization_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'test.grant: no % role %', CASE WHEN p_org_id IS NULL THEN 'global' ELSE 'organization' END, p_role;
  END IF;
END;
$$;

-- An organization (#1092). Approved by default: approved_at set and a slug
-- made from the name plus a random suffix, so suites can reuse a name.
-- Pass p_approved => false for one still under review (no slug).
CREATE FUNCTION test.organization(
  p_name       text DEFAULT 'Test Org',
  p_approved   boolean DEFAULT true,
  p_created_by uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO organizations (name, slug, approved_at, created_by)
  VALUES (
    p_name,
    CASE WHEN p_approved THEN
      trim(both '-' from lower(regexp_replace(p_name, '[^A-Za-z0-9]+', '-', 'g')))
        || '-' || substr(md5(gen_random_uuid()::text), 1, 6)
    END,
    CASE WHEN p_approved THEN now() END,
    p_created_by
  )
  RETURNING id;
$$;

-- The #506 single-registration wrappers, kept for the suites: one participant,
-- one checkout attempt, through start_checkout and settle_checkout_attempt.
-- The app never had a use for them, so they left the schema in #1003.
-- start_checkout takes a fee row and prices it itself (#1111), so p_fee_tier
-- names the tournament's fee row by tier (the standard row when there is no
-- such tier, as for the old early_bird) and p_amount_cents only prices the
-- history written for a tournament whose registration has closed. A tournament
-- with no fee row yet gets a standard one at p_amount_cents, so suites that
-- insert their tournament directly need no fee fixture of their own.
CREATE FUNCTION test.entry_fee_of(p_tournament_id uuid, p_fee_tier text)
RETURNS smallint
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT min(id) FROM tournament_entry_fees
      WHERE tournament_id = p_tournament_id AND tier::text = p_fee_tier),
    (SELECT min(id) FROM tournament_entry_fees
      WHERE tournament_id = p_tournament_id AND tier = 'standard'),
    (SELECT min(id) FROM tournament_entry_fees
      WHERE tournament_id = p_tournament_id));
$$;

CREATE FUNCTION test.create_registration_with_payment(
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
  v_result  jsonb;
  v_t       tournaments;
  v_details tournament_details;
  v_payer   uuid := coalesce(p_payer_user_id, (SELECT user_id FROM players WHERE id = p_player_id));
  v_fee_id  smallint := test.entry_fee_of(p_tournament_id, p_fee_tier);
  v_amt     record;
  v_att     uuid;
  v_reg     uuid;
  v_pay     bigint;
BEGIN
  IF v_fee_id IS NULL THEN
    INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
    VALUES (p_tournament_id, 1, 'standard', p_amount_cents)
    RETURNING id INTO v_fee_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE player_id = p_player_id AND tournament_id = p_tournament_id
  ) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "uq_registrations_player_tournament"'
      USING ERRCODE = 'unique_violation';
  END IF;

  -- History on a tournament whose registration has closed (it has started,
  -- ended or been cancelled) can't go through start_checkout, which refuses
  -- it; the suites still need it, so it is written the way start_checkout
  -- would have written it while registration was open.
  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id;
  IF v_t.status IN ('published', 'cancelled')
     AND now() >= COALESCE(v_t.registration_closed_at, v_t.registration_deadline) THEN
    PERFORM assert_participant_not_self_managed_minor(p_player_id);
    PERFORM assert_payer_acts_for(v_payer, p_player_id);
    SELECT * INTO v_details FROM tournament_details WHERE tournament_id = p_tournament_id;
    SELECT * INTO v_amt FROM compute_registration_amounts(
      p_amount_cents, v_details.commission_rate, v_details.commission_min_cents);

    INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
    VALUES (p_tournament_id, v_payer, v_amt.gross_amount_cents, now() + checkout_hold_interval())
    RETURNING id INTO v_att;
    INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status)
    VALUES (p_player_id, p_tournament_id, v_fee_id, 'pending_payment')
    RETURNING id INTO v_reg;
    INSERT INTO payments (
      checkout_attempt_id, registration_id, tournament_id, entry_fee_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents
    ) VALUES (
      v_att, v_reg, p_tournament_id, v_fee_id,
      v_amt.gross_amount_cents, v_amt.platform_fee_cents, v_amt.net_amount_cents
    ) RETURNING id INTO v_pay;
    UPDATE registrations SET current_payment_id = v_pay WHERE id = v_reg;

    RETURN jsonb_build_object('registration_id', v_reg, 'payment_id', v_pay, 'checkout_attempt_id', v_att);
  END IF;

  v_result := start_checkout(
    v_payer,
    p_tournament_id,
    jsonb_build_array(jsonb_build_object('player_id', p_player_id, 'entry_fee_id', v_fee_id))
  );
  v_reg := (v_result -> 'items' -> 0 ->> 'registration_id')::uuid;

  RETURN jsonb_build_object(
    'registration_id', v_reg,
    'payment_id', (SELECT current_payment_id FROM registrations WHERE id = v_reg),
    'checkout_attempt_id', v_result -> 'checkout_attempt_id'
  );
END;
$$;

CREATE FUNCTION test.start_new_payment_attempt(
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

  IF v_reg.status NOT IN ('pending_payment', 'cancelled') THEN
    RAISE EXCEPTION 'registration % is not resumable (status %)', p_registration_id, v_reg.status
      USING ERRCODE = 'P0001';
  END IF;

  v_result := start_checkout(
    coalesce(p_payer_user_id, (SELECT user_id FROM players WHERE id = v_reg.player_id)),
    v_reg.tournament_id,
    jsonb_build_array(jsonb_build_object(
      'player_id', v_reg.player_id,
      'entry_fee_id', test.entry_fee_of(v_reg.tournament_id, p_fee_tier)
    ))
  );

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'payment_id', (SELECT current_payment_id FROM registrations WHERE id = p_registration_id),
    'checkout_attempt_id', v_result -> 'checkout_attempt_id'
  );
END;
$$;

CREATE FUNCTION test.settle_registration_payment(
  p_payment_id     bigint,
  p_paid           boolean,
  p_amount_cents   integer DEFAULT NULL,
  p_payment_method varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment payments;
  v_result  jsonb;
BEGIN
  SELECT * INTO v_payment FROM payments WHERE id = p_payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment % not found', p_payment_id USING ERRCODE = 'P0002';
  END IF;
  IF v_payment.checkout_attempt_id IS NULL THEN
    RAISE EXCEPTION 'payment % is not a registration payment', p_payment_id USING ERRCODE = 'P0001';
  END IF;

  v_result := settle_checkout_attempt(
    v_payment.checkout_attempt_id, p_paid, p_amount_cents, p_payment_method
  );

  RETURN jsonb_build_object(
    'payment_id', p_payment_id,
    'registration_id', v_payment.registration_id,
    'already_processed', v_result -> 'already_processed',
    'amount_mismatch', v_result -> 'amount_mismatch',
    'newly_confirmed', (v_result -> 'newly_confirmed') ? v_payment.registration_id::text
  );
END;
$$;

-- The CHIP refund (checkout_refunds) a player's refund is part of (#1258).
CREATE FUNCTION test.checkout_refund(p_refund_id integer)
RETURNS integer
LANGUAGE sql
STABLE
AS $$
  SELECT checkout_refund_id FROM public.refunds WHERE id = p_refund_id;
$$;

-- Ends the hold of the checkout a registration is on: its attempt's due_at
-- passes, as it would ten minutes after the checkout started.
CREATE FUNCTION test.lapse_hold(p_registration_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE checkout_attempts a
     SET due_at = now() - interval '1 minute'
    FROM registrations r
    JOIN payments p ON p.id = r.current_payment_id
   WHERE r.id = p_registration_id
     AND a.id = p.checkout_attempt_id;
$$;

-- The same for every checkout on a tournament.
CREATE FUNCTION test.lapse_holds(p_tournament_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE checkout_attempts
     SET due_at = now() - interval '1 minute'
   WHERE tournament_id = p_tournament_id;
$$;

-- A confirmed registration paid in full, as settle_checkout_attempt leaves it:
-- the checkout attempt paid and its checkout entry on the ledger. Works on a
-- tournament that has already ended, which the payout suites need. Makes a
-- new player account unless p_user_id names one.
CREATE FUNCTION test.paid_registration(
  p_tournament_id uuid,
  p_amount_cents  integer DEFAULT 10000,
  p_user_id       uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := coalesce(p_user_id, test.account('paid-' || gen_random_uuid() || '@test.local', 'Paid', 'Player'));
  v_res  jsonb;
BEGIN
  v_res := test.create_registration_with_payment(test.pid(v_user), p_tournament_id, 'standard', p_amount_cents);
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, p_amount_cents);
  RETURN (v_res->>'registration_id')::uuid;
END;
$$;

-- A payment line with its checkout attempt's state, as the suites written
-- before #1112 read it off payments: the attempt holds the status, payment
-- method, paid_at and payer (user_id) for every line it covers.
CREATE VIEW test.payment_lines AS
SELECT p.*, a.status, a.payment_method, a.paid_at, a.payer_user_id AS user_id, a.gateway_transaction_id
FROM payments p
JOIN checkout_attempts a ON a.id = p.checkout_attempt_id;

-- Makes an organization's only accepted agreement the given version, for a
-- suite that needs one to have fallen behind. Acceptances are append-only, so
-- this deletes as a purge does.
CREATE FUNCTION test.set_accepted_agreement(
  p_org     uuid,
  p_version text DEFAULT current_organizer_agreement_version()
)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('app.append_only_purge', 'on', true);
  DELETE FROM organizer_agreement_acceptances WHERE organization_id = p_org;
  PERFORM set_config('app.append_only_purge', '', true);
  INSERT INTO organizer_agreement_acceptances (organization_id, version) VALUES (p_org, p_version);
END;
$$;
