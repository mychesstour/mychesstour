-- =============================================================================
-- Regression test: account deletion covers the guardianship tables (#965).
-- Walks docs/wiki/account-deletion.md step 5 for each kind of account.
--
-- Covers:
--   D1  DELETE FROM users is refused while the account is a guardian, a
--       dependent, a claim's either side, a helper invitation's player, or the
--       grantor of someone else's consent
--   D2  a helper invited by address: the account deletes, and the audit rows
--       of invitations that reached its mailbox lose the address
--   D3  a dependent: once its claim, ended guardianship and the invitations
--       on it are deleted, the account deletes; its consents go by cascade,
--       and the claim and guardianship audit rows lose the address and the
--       relationship, keeping ids, states and the Terms version
--   D4  the guardian deletes once the dependent is settled; a player who sent
--       a helper invitation deletes once it is deleted, and its audit rows go
--       anonymous by the player's id
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.delete_refused(p_user uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    DELETE FROM users WHERE id = p_user;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN true;
  END;
  RAISE EXCEPTION 'deleted %', p_user USING ERRCODE = 'P0001';
EXCEPTION WHEN SQLSTATE 'P0001' THEN
  RETURN false;
END;
$$;

DO $$
DECLARE
  v_guardian uuid;
  v_dependent uuid;
  v_helper   uuid;
  v_player   uuid;
  v_g        uuid;
  v_claim    integer;
  v_invite   uuid;
  v_res      record;
BEGIN
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'gd-guardian@test.local', 'Gina', 'Guardian') RETURNING id INTO v_guardian;
  INSERT INTO users (email, first_name, last_name, account_type)
    VALUES (NULL, 'Dina', 'Dependent', 'managed') RETURNING id INTO v_dependent;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'helpergd@gmail.com', 'Hal', 'Helper') RETURNING id INTO v_helper;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'gd-player@test.local', 'Pia', 'Player') RETURNING id INTO v_player;
  INSERT INTO player_profiles (user_id) VALUES (v_guardian), (v_dependent), (v_helper), (v_player);

  INSERT INTO guardianships (guardian_user_id, dependent_user_id, relationship,
                             basis, authorisation_method, terms_version, terms_accepted_at)
    VALUES (v_guardian, v_dependent, 'carer', 'authorised', 'guardian_attestation', '2026-11-24', now())
    RETURNING id INTO v_g;
  INSERT INTO account_claims (dependent_user_id, guardian_user_id, email, token_hash, expires_at)
    VALUES (v_dependent, v_guardian, 'dina.dependent@test.local', md5('d1') || md5('d2'), now() + interval '2 days')
    RETURNING id INTO v_claim;
  INSERT INTO sensitive_data_consents (user_id, category, granted, version, granted_by, on_behalf_basis)
    VALUES (v_dependent, 'health', true, '2026-11-19', v_guardian, 'authorised');
  INSERT INTO helper_invitations (player_user_id, email, relationship, token_hash, expires_at)
    VALUES (v_player, 'helper.gd@gmail.com', 'carer', repeat('5', 64), now() + interval '1 day')
    RETURNING id INTO v_invite;

  -- ===== D1 ===============================================================
  IF NOT pg_temp.delete_refused(v_guardian) OR NOT pg_temp.delete_refused(v_dependent)
     OR NOT pg_temp.delete_refused(v_player) THEN
    RAISE EXCEPTION 'D1 FAIL: a guardian, dependent or inviting player was deleted';
  END IF;
  RAISE NOTICE 'D1 PASS — the guardianship tables refuse the delete';

  -- ===== D2 ===============================================================
  DELETE FROM helper_invitations WHERE canonical_email(email) = canonical_email('helpergd@gmail.com');
  DELETE FROM users WHERE id = v_helper;
  SELECT * INTO v_res FROM anonymise_user_audit_logs(v_helper);
  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'helper_invitations' AND record_id = v_invite::text
              AND concat(old_data::text, new_data::text) ILIKE '%helper.gd@gmail.com%') THEN
    RAISE EXCEPTION 'D2 FAIL: the helper''s address survives in the invitation audit rows';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'helper_invitations' AND record_id = v_invite::text
                  AND old_data ->> 'player_user_id' = v_player::text AND old_data ->> 'status' = 'pending') THEN
    RAISE EXCEPTION 'D2 FAIL: the invitation audit rows lost their ids or state';
  END IF;
  RAISE NOTICE 'D2 PASS — an invitation that reached the helper''s mailbox loses the address';

  -- ===== D3 ===============================================================
  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE id = v_g;
  DELETE FROM helper_invitations WHERE guardianship_id IN (
    SELECT id FROM guardianships WHERE v_dependent IN (guardian_user_id, dependent_user_id));
  DELETE FROM account_claims WHERE v_dependent IN (dependent_user_id, guardian_user_id);
  DELETE FROM guardianships WHERE v_dependent IN (guardian_user_id, dependent_user_id) AND status <> 'active';
  DELETE FROM users WHERE id = v_dependent;
  SELECT * INTO v_res FROM anonymise_user_audit_logs(v_dependent);
  IF EXISTS (SELECT 1 FROM sensitive_data_consents WHERE user_id = v_dependent) THEN
    RAISE EXCEPTION 'D3 FAIL: the dependent''s consents survived';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'account_claims' AND record_id = v_claim::text
              AND concat(old_data::text, new_data::text) ILIKE '%dina.dependent@test.local%')
     OR EXISTS (SELECT 1 FROM audit_logs WHERE table_name IN ('account_claims', 'helper_invitations')
              AND concat(old_data::text, new_data::text) LIKE '%' || md5('d1') || '%') THEN
    RAISE EXCEPTION 'D3 FAIL: the claim''s address or token hash survives';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'guardianships' AND record_id = v_g::text
              AND concat(old_data::text, new_data::text) ~ '"(carer|authorised|guardian_attestation)"') THEN
    RAISE EXCEPTION 'D3 FAIL: the guardianship''s relationship survives';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'guardianships' AND record_id = v_g::text
                  AND action = 'DELETE' AND old_data ->> 'terms_version' = '2026-11-24'
                  AND old_data ->> 'status' = 'revoked' AND old_data ->> 'guardian_user_id' = v_guardian::text) THEN
    RAISE EXCEPTION 'D3 FAIL: the guardianship audit rows lost their ids, state or Terms version';
  END IF;
  RAISE NOTICE 'D3 PASS — a dependent deletes once settled, and its links go anonymous';

  -- ===== D4 ===============================================================
  DELETE FROM users WHERE id = v_guardian;
  SELECT * INTO v_res FROM anonymise_user_audit_logs(v_guardian);
  DELETE FROM helper_invitations WHERE player_user_id = v_player;
  DELETE FROM users WHERE id = v_player;
  SELECT * INTO v_res FROM anonymise_user_audit_logs(v_player);
  IF EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'helper_invitations' AND record_id = v_invite::text
              AND (old_data ->> 'relationship' = 'carer' OR new_data ->> 'relationship' = 'carer')) THEN
    RAISE EXCEPTION 'D4 FAIL: the player''s invitation still says what the helper was for';
  END IF;
  RAISE NOTICE 'D4 PASS — the guardian and the inviting player delete once settled';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
