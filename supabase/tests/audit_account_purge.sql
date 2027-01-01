-- =============================================================================
-- Regression test for purge_account_audit_logs (#503, #1112).
--
-- audit_logs keeps full snapshots, so deleting an account leaves its data
-- behind unless the purge (docs/wiki/account-deletion.md) also clears that
-- history: deleted at once, except money rows, which stay until they are 1 year old, with
-- personal data anonymised.
--
-- Covers:
--   X1  a live account (deleted_at NULL) is refused with USER_NOT_DELETED, and
--       so is a live player
--   X2  after a soft delete, every users, players, player_details,
--       player_national_rating_ids, oku_verifications, organization_staff and user_global_roles audit row
--       of the person is gone
--   X3  a registration never confirmed loses its history; a confirmed one
--       keeps it, as do its payment and checkout attempt; the attempt's
--       checkout link is anonymised and its amounts, ids and states are not
--   X4  a row the person authored about an organization stays, without
--       changed_by
--   X5  re-running changes nothing
--   X6  another user's history is untouched, and "Users can view own account
--       audit logs" still returns exactly their own rows
--   X7  the hard-delete path: the DELETE snapshot goes too
--   X8  invitations (#470) that reached the person, at their current address
--       or one they used before, lose their history; one to someone else and
--       one the person sent stay
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

-- The test moves a tournament into the past after someone has paid for it.
ALTER TABLE tournaments DISABLE TRIGGER guard_paid_fields;
ALTER TABLE tournaments DISABLE TRIGGER guard_deadline_later;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'xp-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', 3000);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.checkout(p_payer uuid, p_t uuid) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT start_checkout(p_payer, p_t,
    jsonb_build_array(jsonb_build_object('player_id', test.player_of(p_payer), 'entry_fee_id', 1)));
$$;

CREATE FUNCTION pg_temp.history(p_table text, p_record text) RETURNS integer
LANGUAGE sql AS $$
  SELECT count(*)::integer FROM audit_logs WHERE table_name = p_table AND record_id = p_record;
$$;

DO $$
DECLARE
  v_a          uuid;
  v_b          uuid;
  v_c          uuid;
  v_d          uuid;
  v_inviter    uuid;
  v_pa         uuid;
  v_pb         uuid;
  v_pc         uuid;
  v_org        uuid;
  v_inv_org    uuid;
  v_res        jsonb;
  v_paid       uuid;
  v_paid_reg   uuid;
  v_unpaid_reg uuid;
  v_before     text;
  v_table      text;
  v_count      integer;
  v_json       jsonb;
  v_run        record;
BEGIN
  -- ---- fixtures (service role: RLS not enforced) --------------------------
  v_a := test.account('purge-me@test.local', 'Zzaisyah', 'Rahmanova', gen_random_uuid());
  v_pa := test.pid(v_a);
  UPDATE player_details SET date_of_birth = '2000-05-17' WHERE player_id = v_pa;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id) VALUES (v_pa, 'SG', 930000002);
  INSERT INTO oku_verifications (player_id, status, document_path, submitted_by, submitted_at, reviewed_at, review_note)
    VALUES (v_pa, 'rejected', 'players/' || v_pa || '/oku/card.pdf', v_a, now(), now(),
            'Card shows a diagnosis of zzcondition');
  v_b := test.account('keep-me@test.local', 'Bryan', 'Keepwell', gen_random_uuid());
  v_pb := test.pid(v_b);

  v_org := test.organization('PURGE ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organization_staff (organization_id, user_id, role_id)
    SELECT v_org, v_b, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO organization_staff (organization_id, user_id, role_id)
    SELECT v_org, v_a, id FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO user_global_roles (user_id, role_id)
    SELECT v_a, id FROM roles WHERE name = 'platform_admin';

  v_res := pg_temp.checkout(v_a, pg_temp.tournament(v_org, 'XP PAID'));
  v_paid := (v_res->>'checkout_attempt_id')::uuid;
  v_paid_reg := (v_res->'items'->0->>'registration_id')::uuid;
  UPDATE checkout_attempts SET gateway_transaction_id = 'purge-chip-1', checkout_url = 'https://gate.example/p/secret'
    WHERE id = v_paid;
  PERFORM settle_checkout_attempt(v_paid, true, 3000, 'fpx_b2c');
  -- A snapshot from before the column was renamed (#1282).
  INSERT INTO audit_logs (table_name, record_id, action, new_data)
  SELECT table_name, record_id, action, new_data - 'gateway_transaction_id' || '{"chip_purchase_id": "purge-chip-0"}'
  FROM audit_logs WHERE table_name = 'checkout_attempts' AND record_id = v_paid::text AND action = 'INSERT';
  v_res := pg_temp.checkout(v_a, pg_temp.tournament(v_org, 'XP UNPAID'));
  v_unpaid_reg := (v_res->'items'->0->>'registration_id')::uuid;

  -- Written AS user A, so changed_by = A.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a)::text, true);
  UPDATE organizations SET name = 'PURGE ORG RENAMED' WHERE id = v_org;
  PERFORM set_config('request.jwt.claims', '{}', true);

  SELECT md5(string_agg(row_to_json(a)::text, '|' ORDER BY a.id)) INTO v_before
    FROM audit_logs a WHERE a.record_id IN (v_b::text, v_pb::text);

  -- Guard against a vacuous pass: everything below must be there going in.
  FOREACH v_table IN ARRAY ARRAY['users', 'organization_staff', 'user_global_roles'] LOOP
    IF pg_temp.history(v_table, v_a::text) = 0 THEN
      RAISE EXCEPTION 'fixture FAIL: user A has no % history', v_table;
    END IF;
  END LOOP;
  FOREACH v_table IN ARRAY ARRAY['players', 'player_details', 'player_national_rating_ids', 'oku_verifications'] LOOP
    IF pg_temp.history(v_table, v_pa::text) = 0 THEN
      RAISE EXCEPTION 'fixture FAIL: user A''s player has no % history', v_table;
    END IF;
  END LOOP;
  IF pg_temp.history('registrations', v_paid_reg::text) = 0
     OR pg_temp.history('registrations', v_unpaid_reg::text) = 0
     OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'checkout_attempts' AND record_id = v_paid::text
                     AND new_data ->> 'checkout_url' LIKE '%secret') THEN
    RAISE EXCEPTION 'fixture FAIL: a registration has no history, or the checkout link was not recorded';
  END IF;

  -- ---- X1: a live account is refused --------------------------------------
  FOR v_table IN SELECT unnest(ARRAY[v_a, v_pa]::text[]) LOOP
    BEGIN
      PERFORM purge_account_audit_logs(v_table::uuid);
      RAISE EXCEPTION 'X1 FAIL: a live account or player lost its history';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'USER_NOT_DELETED' THEN
        RAISE EXCEPTION 'X1 FAIL: expected USER_NOT_DELETED, got %', SQLERRM;
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'X1 PASS — a live account or player is refused';

  -- ---- X2: soft delete, then purge ----------------------------------------
  -- Refused while the account has a role, a payment under way or an entry in
  -- a tournament still to come (#1050).
  DELETE FROM user_global_roles WHERE user_id = v_a;
  PERFORM test.lapse_hold(v_unpaid_reg);
  UPDATE tournaments SET start_date = current_date - 5, end_date = current_date - 5,
         published_at = now() - interval '60 days', registration_closed_at = now() - interval '8 days',
         registration_deadline = now() - interval '8 days'
  WHERE id IN (SELECT tournament_id FROM registrations WHERE player_id = v_pa);
  UPDATE users SET deleted_at = now() WHERE id = v_a;
  SELECT count(*) INTO v_count FROM audit_logs
    WHERE (table_name IN ('users', 'organization_staff', 'user_global_roles') AND record_id = v_a::text)
       OR (table_name IN ('players', 'player_details', 'player_national_rating_ids', 'oku_verifications') AND record_id = v_pa::text)
       OR (table_name = 'registrations' AND record_id = v_unpaid_reg::text);
  SELECT * INTO v_run FROM purge_account_audit_logs(v_a);
  IF v_run.rows_deleted <> v_count THEN
    RAISE EXCEPTION 'X2 FAIL: deleted % rows, expected %', v_run.rows_deleted, v_count;
  END IF;
  IF EXISTS (
    SELECT 1 FROM audit_logs a
    WHERE concat(a.old_data::text, a.new_data::text) ~* 'purge-me@|zzaisyah|rahmanova|2000-05-17|zzcondition'
       OR (a.table_name IN ('users', 'organization_staff', 'user_global_roles') AND a.record_id = v_a::text)
       OR (a.table_name IN ('players', 'player_details', 'player_national_rating_ids', 'oku_verifications') AND a.record_id = v_pa::text)
  ) THEN
    RAISE EXCEPTION 'X2 FAIL: some of user A''s history survives';
  END IF;
  RAISE NOTICE 'X2 PASS — % non-money rows deleted', v_run.rows_deleted;

  -- ---- X3: money stays, anonymised ----------------------------------------
  IF pg_temp.history('registrations', v_unpaid_reg::text) <> 0 THEN
    RAISE EXCEPTION 'X3 FAIL: a registration never confirmed kept its history';
  END IF;
  IF pg_temp.history('registrations', v_paid_reg::text) = 0
     OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'payments'
                     AND new_data ->> 'registration_id' = v_paid_reg::text) THEN
    RAISE EXCEPTION 'X3 FAIL: the confirmed registration or its payment lost its history';
  END IF;
  IF v_run.rows_anonymised = 0 OR EXISTS (
    SELECT 1 FROM audit_logs WHERE table_name = 'checkout_attempts'
      AND concat(old_data::text, new_data::text) LIKE '%secret%'
  ) THEN
    RAISE EXCEPTION 'X3 FAIL: the checkout link survives';
  END IF;
  SELECT new_data INTO v_json FROM audit_logs
    WHERE table_name = 'checkout_attempts' AND record_id = v_paid::text AND action = 'UPDATE' ORDER BY id DESC LIMIT 1;
  IF v_json ->> 'status' IS DISTINCT FROM 'paid' OR (v_json ->> 'total_gross_cents')::integer IS DISTINCT FROM 3000
     OR v_json ->> 'gateway_transaction_id' IS DISTINCT FROM 'purge-chip-1' OR v_json ->> 'payer_user_id' IS DISTINCT FROM v_a::text
     OR v_json ->> 'paid_at' = '[anonymised]' OR v_json ->> 'checkout_url' IS DISTINCT FROM '[anonymised]' THEN
    RAISE EXCEPTION 'X3 FAIL: the paid attempt kept the wrong keys: %', v_json;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs WHERE table_name = 'checkout_attempts' AND record_id = v_paid::text
      AND new_data ->> 'chip_purchase_id' = 'purge-chip-0'
  ) THEN
    RAISE EXCEPTION 'X3 FAIL: the purchase''s id is lost from a snapshot with its old name';
  END IF;
  RAISE NOTICE 'X3 PASS — money rows stay, without the checkout link';

  -- ---- X4: a row authored about someone else's record ---------------------
  SELECT new_data INTO v_json FROM audit_logs
    WHERE table_name = 'organizations' AND record_id = v_org::text AND action = 'UPDATE'
    ORDER BY id DESC LIMIT 1;
  IF v_json ->> 'name' IS DISTINCT FROM 'PURGE ORG RENAMED' OR v_run.changed_by_cleared < 1
     OR EXISTS (SELECT 1 FROM audit_logs WHERE changed_by = v_a AND table_name = 'organizations') THEN
    RAISE EXCEPTION 'X4 FAIL: the organization''s row is gone or still names user A';
  END IF;
  RAISE NOTICE 'X4 PASS — the organization''s history stays, without who changed it';

  -- ---- X5: idempotent -----------------------------------------------------
  SELECT * INTO v_run FROM purge_account_audit_logs(v_a);
  IF v_run.rows_deleted <> 0 OR v_run.rows_anonymised <> 0 OR v_run.changed_by_cleared <> 0 THEN
    RAISE EXCEPTION 'X5 FAIL: a second run reports %', v_run;
  END IF;
  RAISE NOTICE 'X5 PASS — re-running changes nothing';

  -- ---- X6: another user is untouched, and still sees their own rows -------
  IF (SELECT md5(string_agg(row_to_json(a)::text, '|' ORDER BY a.id))
        FROM audit_logs a WHERE a.record_id IN (v_b::text, v_pb::text)) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'X6 FAIL: user B''s audit history changed';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM audit_logs WHERE table_name IN ('users', 'players', 'player_details');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  IF v_count = 0 OR v_count <> pg_temp.history('users', v_b::text) + pg_temp.history('players', v_pb::text)
                              + pg_temp.history('player_details', v_pb::text) THEN
    RAISE EXCEPTION 'X6 FAIL: user B sees % account rows through RLS, not exactly their own', v_count;
  END IF;
  RAISE NOTICE 'X6 PASS — other users untouched; their own-account view still works';

  -- ---- X7: hard delete ----------------------------------------------------
  v_c := test.account('hard-delete@test.local', 'Zzchandra', 'Gonewell', gen_random_uuid());
  v_pc := test.pid(v_c);
  DELETE FROM users WHERE id = v_c;  -- cascades to players
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'users' AND record_id = v_c::text AND action = 'DELETE'
      AND old_data ->> 'email' = 'hard-delete@test.local'
  ) THEN
    RAISE EXCEPTION 'X7 fixture FAIL: expected the DELETE snapshot to carry the email';
  END IF;
  PERFORM purge_account_audit_logs(v_c);
  IF EXISTS (SELECT 1 FROM audit_logs a
              WHERE a.record_id IN (v_c::text, v_pc::text)
                 OR concat(a.old_data::text, a.new_data::text) ~* 'hard-delete@|zzchandra|gonewell') THEN
    RAISE EXCEPTION 'X7 FAIL: history survives a hard delete';
  END IF;
  RAISE NOTICE 'X7 PASS — a hard-deleted account leaves nothing, DELETE snapshot included';

  -- ---- X8: invitations ----------------------------------------------------
  v_d := test.account('x8-old@test.local', 'Dewi', 'Moved', gen_random_uuid());
  -- An address change: the users snapshots now hold both addresses.
  UPDATE users SET email = 'x8-new@test.local' WHERE id = v_d;
  v_inviter := test.account('x8-inviter@test.local', 'Ivan', 'Viter', gen_random_uuid());
  v_inv_org := test.organization('X8 ORG');
  INSERT INTO organization_staff (organization_id, user_id, role_id)
    SELECT v_inv_org, v_inviter, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  PERFORM create_organization_invitation(v_inv_org, 'x8-old@test.local', 'admin', v_inviter,
                                         encode(sha256('x8-a'::bytea), 'hex'));
  PERFORM create_organization_invitation(v_inv_org, 'x8-new@test.local', 'admin', v_inviter,
                                         encode(sha256('x8-b'::bytea), 'hex'));
  PERFORM create_organization_invitation(v_inv_org, 'x8-someone@test.local', 'admin', v_inviter,
                                         encode(sha256('x8-c'::bytea), 'hex'));
  DELETE FROM organization_invitations WHERE email = 'x8-new@test.local';
  DELETE FROM users WHERE id = v_d;
  PERFORM purge_account_audit_logs(v_d);
  IF EXISTS (SELECT 1 FROM audit_logs a WHERE a.table_name = 'organization_invitations'
              AND concat(a.old_data::text, a.new_data::text) ~* 'x8-old@|x8-new@') THEN
    RAISE EXCEPTION 'X8 FAIL: an invitation to one of the person''s addresses kept its history';
  END IF;
  DELETE FROM users WHERE id = v_inviter;
  PERFORM purge_account_audit_logs(v_inviter);
  IF NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.table_name = 'organization_invitations'
                  AND a.new_data ->> 'email' = 'x8-someone@test.local') THEN
    RAISE EXCEPTION 'X8 FAIL: an invitation to someone else lost its history';
  END IF;
  RAISE NOTICE 'X8 PASS — only invitations that reached the person lose their history';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
