-- =============================================================================
-- Regression test: accounts and players are kept apart (#1000).
--
-- users holds registered accounts only, and users.id is the auth id (the JWT
-- sub). A person who plays is a players row with its own random id;
-- an account holder's player row points back at the account through
-- players.user_id, and a dependent's has none. Registrations,
-- consents, bank accounts, winners and prize awards name the player.
--
-- WHY THE IDS NEVER MATCH: a player's id is never the account's id, so a
-- policy or function that compares an account id with a player column fails
-- loudly here instead of passing by accident.
--
-- Covers:
--   I1  auth.uid() is the JWT sub; app_player_id() is the caller's own
--       player row, which has a different id
--   I2  with no guardianship, can_act_for() is the self check on the player
--       id; the caller's account id never authorises anything
--   I3  per-player isolation on player_details, registrations, payments and
--       refunds (players itself is public)
--   I4  users: own row visible, others not
--   I5  user_global_roles and audit_logs stay self-only: the caller sees the
--       audit rows of their own account and their own player row
--   I6  a client session can't rewrite users.id, users.verified_at or
--       players.user_id
--   I7  a session with no account resolves to no player and sees nothing
--   I8  a signup writes one users row and one player row, linked
--   I9  deleting an account deletes its player row; an account that paid
--       for a checkout can't be deleted while the attempt is kept (payer
--       RESTRICT), and the registration and payment stay
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it
-- builds throwaway fixtures and persists NOTHING. A failing assertion RAISEs;
-- on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org        uuid;
  v_tournament uuid;
  v_admin_role integer;

  v_a          uuid := gen_random_uuid();
  v_b          uuid := gen_random_uuid();
  v_pa         uuid;
  v_pb         uuid;

  v_res        jsonb;
  v_reg_a      uuid;
  v_reg_b      uuid;
  v_pay_a      bigint;
  v_pay_b      bigint;
  v_gross      integer;
  v_count      integer;
  v_got        uuid;
  v_bool       boolean;
  v_c          uuid := gen_random_uuid();
BEGIN
  -- ---- fixtures (service role: RLS not enforced) --------------------------
  v_org := test.organization('IDENTITY ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  PERFORM test.account('identity-a@test.local', 'A', 'T', v_a);
  PERFORM test.account('identity-b@test.local', 'B', 'T', v_b);
  v_pa := test.player_of(v_a);
  v_pb := test.player_of(v_b);

  IF v_pa IS NULL OR v_pa = v_a OR v_pb = v_b THEN
    RAISE EXCEPTION 'SETUP FAIL: a player id is missing or equals its account id';
  END IF;

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'IDENTITY T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_tournament;

  v_res := test.create_registration_with_payment(v_pa, v_tournament, 'standard', 10000);
  v_reg_a := (v_res->>'registration_id')::uuid;
  v_pay_a := (v_res->>'payment_id')::bigint;
  SELECT gross_amount_cents INTO v_gross FROM payments WHERE id = v_pay_a;
  PERFORM test.settle_registration_payment(v_pay_a, true, v_gross, 'fpx_b2c');

  v_res := test.create_registration_with_payment(v_pb, v_tournament, 'standard', 10000);
  v_reg_b := (v_res->>'registration_id')::uuid;
  v_pay_b := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_pay_b, true, v_gross, 'visa');

  INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES (v_reg_a, (SELECT current_payment_id FROM registrations WHERE id = v_reg_a), 'tournament_cancelled'),
           (v_reg_b, (SELECT current_payment_id FROM registrations WHERE id = v_reg_b), 'tournament_cancelled');

  -- Give B a global role, so I5's self-only check has something to not-see.
  INSERT INTO roles (name, scope) VALUES ('platform_admin', 'global')
    ON CONFLICT (name) DO NOTHING;
  SELECT id INTO v_admin_role FROM roles WHERE name = 'platform_admin';
  INSERT INTO user_global_roles (user_id, role_id) VALUES (v_b, v_admin_role);

  -- ---- act as account A ----------------------------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a)::text, true);
  SET LOCAL ROLE authenticated;

  -- ===== I1 ================================================================
  IF auth.uid() IS DISTINCT FROM v_a THEN
    RAISE EXCEPTION 'I1 FAIL: auth.uid()=% (expected %)', auth.uid(), v_a;
  END IF;
  IF app_player_id() IS DISTINCT FROM v_pa THEN
    RAISE EXCEPTION 'I1 FAIL: app_player_id()=% (expected the player row %)', app_player_id(), v_pa;
  END IF;
  RAISE NOTICE 'I1 PASS — auth.uid() is the account, app_player_id() the player';

  -- ===== I2 ================================================================
  IF NOT can_act_for(v_pa) THEN
    RAISE EXCEPTION 'I2 FAIL: can_act_for(own player) was false';
  END IF;
  IF can_act_for(v_pb) THEN
    RAISE EXCEPTION 'I2 FAIL: can_act_for(another player) was true with no guardianship between them';
  END IF;
  IF can_act_for(v_a) THEN
    RAISE EXCEPTION 'I2 FAIL: can_act_for(own account id) was true — account and player ids are being conflated';
  END IF;
  RAISE NOTICE 'I2 PASS — can_act_for() authorises the own player only, never an account id';

  -- ===== I3 ================================================================
  SELECT count(*) INTO v_count FROM player_details;
  IF v_count <> 1 OR NOT EXISTS (SELECT 1 FROM player_details WHERE player_id = v_pa) THEN
    RAISE EXCEPTION 'I3 FAIL: player details visible=% (expected own only)', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM registrations;
  IF v_count <> 1 OR NOT EXISTS (SELECT 1 FROM registrations WHERE id = v_reg_a) THEN
    RAISE EXCEPTION 'I3 FAIL: registrations visible=% (expected own only)', v_count;
  END IF;

  IF EXISTS (SELECT 1 FROM payments WHERE id = v_pay_b)
     OR NOT EXISTS (SELECT 1 FROM payments WHERE id = v_pay_a) THEN
    RAISE EXCEPTION 'I3 FAIL: payments are not scoped to the caller';
  END IF;

  IF EXISTS (SELECT 1 FROM refunds WHERE registration_id = v_reg_b)
     OR NOT EXISTS (SELECT 1 FROM refunds WHERE registration_id = v_reg_a) THEN
    RAISE EXCEPTION 'I3 FAIL: refunds are not scoped to the caller';
  END IF;
  RAISE NOTICE 'I3 PASS — players/registrations/payments/refunds scoped to the caller';

  -- ===== I4 ================================================================
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = v_a) THEN
    RAISE EXCEPTION 'I4 FAIL: own users row was NOT readable';
  END IF;
  IF EXISTS (SELECT 1 FROM users WHERE id = v_b) THEN
    RAISE EXCEPTION 'I4 FAIL: another user''s users row was readable';
  END IF;
  RAISE NOTICE 'I4 PASS — users row scoped to the caller';

  -- ===== I5 ================================================================
  IF EXISTS (SELECT 1 FROM user_global_roles WHERE user_id = v_b) THEN
    RAISE EXCEPTION 'I5 FAIL: another user''s global role was readable';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs
             WHERE (table_name = 'users' AND record_id = v_b::text)
                OR (table_name = 'players' AND record_id = v_pb::text)) THEN
    RAISE EXCEPTION 'I5 FAIL: another user''s account or player audit logs were readable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'users' AND record_id = v_a::text)
     OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'players' AND record_id = v_pa::text) THEN
    RAISE EXCEPTION 'I5 FAIL: the caller can''t read their own account and player audit logs';
  END IF;
  RAISE NOTICE 'I5 PASS — user_global_roles and audit_logs remain self-only';

  -- ===== I6 ================================================================
  -- These assert on the data, not on which layer refused the write: the grant
  -- raises insufficient_privilege and a policy would match zero rows. Either
  -- is fine; a changed row is not.
  BEGIN
    UPDATE users SET id = gen_random_uuid() WHERE id = v_a;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = v_a) THEN
    RAISE EXCEPTION 'I6 FAIL: a client session rewrote its own users.id';
  END IF;

  BEGIN
    UPDATE users SET verified_at = '2000-01-01' WHERE id = v_a;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  SELECT verified_at = '2000-01-01' INTO v_bool FROM users WHERE id = v_a;
  IF v_bool THEN
    RAISE EXCEPTION 'I6 FAIL: a client session self-verified its own account';
  END IF;

  BEGIN
    UPDATE players SET user_id = NULL WHERE id = v_pa;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  SELECT user_id INTO v_got FROM players WHERE id = v_pa;
  IF v_got IS DISTINCT FROM v_a THEN
    RAISE EXCEPTION 'I6 FAIL: a client session unlinked its own player row';
  END IF;
  RAISE NOTICE 'I6 PASS — users.id, verified_at and players.user_id are not client-writable';

  -- ===== I7 ================================================================
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
  IF app_player_id() IS NOT NULL THEN
    RAISE EXCEPTION 'I7 FAIL: a sub with no account resolved to a player';
  END IF;
  IF EXISTS (SELECT 1 FROM registrations) OR EXISTS (SELECT 1 FROM player_details) THEN
    RAISE EXCEPTION 'I7 FAIL: a session with no account read rows (must fail closed)';
  END IF;
  RAISE NOTICE 'I7 PASS — a session with no account resolves NULL and every policy fails closed';

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);

  -- ===== I8 ================================================================
  SELECT count(*) INTO v_count FROM players;
  INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (v_c, 'identity-c@test.local', '{"first_name":" Cy ","last_name":"Signup","date_of_birth":"1990-01-01"}'::jsonb);
  IF (SELECT count(*) FROM users WHERE id = v_c) <> 1
     OR (SELECT count(*) FROM players) <> v_count + 1
     OR NOT EXISTS (SELECT 1 FROM players
                    WHERE user_id = v_c AND id <> v_c
                      AND first_name = 'Cy' AND last_name = 'Signup') THEN
    RAISE EXCEPTION 'I8 FAIL: a signup did not write exactly one account and one linked player';
  END IF;
  RAISE NOTICE 'I8 PASS — a signup writes one account and its own player row';

  -- ===== I9 ================================================================
  DELETE FROM users WHERE id = v_c;
  IF EXISTS (SELECT 1 FROM players WHERE user_id = v_c) THEN
    RAISE EXCEPTION 'I9 FAIL: the deleted account''s player row survived';
  END IF;
  DELETE FROM user_global_roles WHERE user_id = v_b;
  BEGIN
    DELETE FROM users WHERE id = v_b;
    RAISE EXCEPTION 'I9 FAIL: an account that paid for a checkout was deleted';
  EXCEPTION WHEN foreign_key_violation THEN
    IF SQLERRM NOT LIKE '%checkout_attempts_payer_user_id_fkey%' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM players WHERE id = v_pb)
     OR NOT EXISTS (SELECT 1 FROM registrations WHERE id = v_reg_b AND player_id = v_pb)
     OR NOT EXISTS (SELECT 1 FROM test.payment_lines WHERE id = v_pay_b AND user_id = v_b AND status = 'paid') THEN
    RAISE EXCEPTION 'I9 FAIL: the payer''s player, registration or payment changed';
  END IF;
  RAISE NOTICE 'I9 PASS — an account goes with its player row; a payer''s account stays with its money records';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
