-- =============================================================================
-- Regression test: organization_bank_accounts (#1097), its CHIP Send verdicts
-- and the admin name review (#519, #374).
--
-- The sync register response and the CHIP Send webhook can both settle the same
-- account, in either order, and the webhook can be redelivered. The invariant
-- under test: the FIRST verdict sticks, nothing after it changes the row, and
-- a verdict for an account that is no longer current is ignored.
--
-- Covers:
--   C1  the CHECKs: a plain account number is 5 to 20 digits; a masked one
--       (**** and the last four) is inactive and redacted; a rejection has a
--       reason and nothing else does; checked_at is set exactly once a verdict
--       is in; a review note comes with reviewed_at
--   C2  one active account per organization, and two organizations can't be
--       paid into the same active account
--   V1  a verdict for an unknown account is ignored (already_processed, not
--       active), so the webhook stops retrying
--   V2  verified: status, checked_at and the chip id stamped
--   V3  a repeat verified call is a no-op
--   V4  a later rejection can't overwrite a verification
--   V5  rejected: status, reason and checked_at recorded
--   V6  a blank reason falls back to a generic one
--   V7  a NULL chip id never clears a stored one
--   V8  a verdict for a superseded (inactive) account is ignored and the row
--       stays as it was
--   V9  verified but the bank's holder name didn't match: name_mismatch, the
--       bank's name stored (#374)
--   V10 p_name_matched defaults to false
--   V11 a name_mismatch settled without a bank name is settled again by the
--       call that brings one; once it has a name it is terminal
--   V12 a verdict that stands still records a bank name it lacked
--   N1  review_bank_account_name confirm: verified, reviewer and note kept
--   N2  reject: rejected, the note is the owner-facing reason
--   N3  refusals: no platform.bank_account.review, unknown action, blank note,
--       unknown id, not under review
--   N4  a superseded account can't be reviewed (SUPERSEDED, #704)
--   R1  reads: admins holding platform.bank_account.read only; clients write
--       nothing and call none of the functions
--
-- Replacing an account through set_organization_bank_account is in
-- organization_staff.sql (#1099), and the mask a payout forces on a replaced
-- account is in payouts.sql (PO8).
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.bank(p_org uuid, p_number text, p_active boolean DEFAULT true)
RETURNS uuid
LANGUAGE sql
AS $$
  INSERT INTO organization_bank_accounts (
    organization_id, bank_name, bank_code, account_holder, account_number, is_active
  ) VALUES (p_org, 'Maybank', 'MBBEMYKL', 'KL Chess Association', p_number, p_active)
  RETURNING id;
$$;

DO $$
DECLARE
  v_owner_auth uuid := gen_random_uuid();
  v_owner      uuid;
  v_admin      uuid;
  v_org        uuid;
  v_org2       uuid;
  v_bank       uuid;
  v_old        uuid;
  v_result     jsonb;
  v_row        organization_bank_accounts;
  v_count      integer;
BEGIN
  v_owner := test.account('bank.owner@gmail.com', 'Bea', 'Owner', v_owner_auth);
  v_admin := test.admin();
  v_org := test.organization('BANK ORG', true, v_owner);
  v_org2 := test.organization('BANK ORG TWO', true, v_owner);

  -- ---- C1: the CHECKs --------------------------------------------------------
  BEGIN
    PERFORM pg_temp.bank(v_org, '51-40');
    RAISE EXCEPTION 'C1 FAIL: an account number with a hyphen';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_bank_accounts_account_number_digits%' THEN RAISE; END IF;
  END;
  v_bank := pg_temp.bank(v_org, '514012345678', false);
  BEGIN
    UPDATE organization_bank_accounts SET account_number = '****5678' WHERE id = v_bank;
    RAISE EXCEPTION 'C1 FAIL: a masked number without redacted_at';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE organization_bank_accounts
     SET account_number = '****5678', redacted_at = now()
   WHERE id = v_bank;
  BEGIN
    UPDATE organization_bank_accounts SET is_active = true WHERE id = v_bank;
    RAISE EXCEPTION 'C1 FAIL: a redacted account made active';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE organization_bank_accounts SET status = 'rejected', checked_at = now() WHERE id = v_bank;
    RAISE EXCEPTION 'C1 FAIL: a rejection with no reason';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_bank_accounts_rejection_reason%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_bank_accounts SET status = 'verified' WHERE id = v_bank;
    RAISE EXCEPTION 'C1 FAIL: a verdict with no checked_at';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_bank_accounts_checked_at%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE organization_bank_accounts SET review_note = 'Looks fine' WHERE id = v_bank;
    RAISE EXCEPTION 'C1 FAIL: a review note with no reviewed_at';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%chk_organization_bank_accounts_review_shape%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C1 PASS — account numbers, masks, reasons and stamps are checked';

  -- ---- C2: one active account, one destination -----------------------------------
  v_bank := pg_temp.bank(v_org, '514000000001');
  BEGIN
    PERFORM pg_temp.bank(v_org, '514000000002');
    RAISE EXCEPTION 'C2 FAIL: two active accounts';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_organization_bank_accounts_active%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM pg_temp.bank(v_org2, '514000000001');
    RAISE EXCEPTION 'C2 FAIL: two organizations paid into one account';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM NOT LIKE '%uq_organization_bank_accounts_destination%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C2 PASS — one active account each, never shared';

  -- ---- V1: unknown account ------------------------------------------------------
  v_result := settle_bank_account_verification(gen_random_uuid(), 1, true, NULL, 'X', true);
  IF NOT (v_result->>'already_processed')::boolean OR (v_result->>'is_active')::boolean THEN
    RAISE EXCEPTION 'V1 FAIL: unknown account = %', v_result;
  END IF;
  RAISE NOTICE 'V1 PASS — an unknown account is ignored';

  -- ---- V2: verified -------------------------------------------------------------
  v_result := settle_bank_account_verification(v_bank, 101, true, NULL, 'KL CHESS ASSOCIATION', true);
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF (v_result->>'already_processed')::boolean OR v_row.status <> 'verified'
     OR v_row.checked_at IS NULL OR v_row.gateway_bank_account_id <> 101
     OR v_row.gateway_bank_holder_name <> 'KL CHESS ASSOCIATION'
     OR v_result->>'organization_id' <> v_org::text THEN
    RAISE EXCEPTION 'V2 FAIL: % / %', v_result, row_to_json(v_row);
  END IF;
  IF v_result ? 'owner' OR v_result ? 'player_id' THEN
    RAISE EXCEPTION 'V2 FAIL: the result still names an owner kind: %', v_result;
  END IF;
  RAISE NOTICE 'V2 PASS — verified, stamped';

  -- ---- V3 / V4: the first verdict sticks ------------------------------------------
  v_result := settle_bank_account_verification(v_bank, 101, true, NULL, NULL, true);
  IF NOT (v_result->>'already_processed')::boolean THEN
    RAISE EXCEPTION 'V3 FAIL: a repeat verdict was processed';
  END IF;
  v_result := settle_bank_account_verification(v_bank, 101, false, 'Closed');
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF v_row.status <> 'verified' OR v_row.rejection_reason IS NOT NULL THEN
    RAISE EXCEPTION 'V4 FAIL: a later rejection overwrote a verification';
  END IF;
  RAISE NOTICE 'V3/V4 PASS — the first verdict sticks';

  -- ---- V5 / V6 / V7: rejections ------------------------------------------------------
  UPDATE organization_bank_accounts SET is_active = false WHERE id = v_bank;
  v_bank := pg_temp.bank(v_org, '514000000003');
  UPDATE organization_bank_accounts SET gateway_bank_account_id = 202 WHERE id = v_bank;
  PERFORM settle_bank_account_verification(v_bank, NULL, false, '   ');
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF v_row.status <> 'rejected' OR v_row.checked_at IS NULL
     OR coalesce(btrim(v_row.rejection_reason), '') = '' THEN
    RAISE EXCEPTION 'V5/V6 FAIL: %', row_to_json(v_row);
  END IF;
  IF v_row.gateway_bank_account_id IS DISTINCT FROM 202 THEN
    RAISE EXCEPTION 'V7 FAIL: a NULL chip id cleared the stored one';
  END IF;
  RAISE NOTICE 'V5/V6/V7 PASS — rejected with a reason, chip id kept';

  -- ---- V8: a superseded account is ignored ------------------------------------------
  UPDATE organization_bank_accounts SET is_active = false WHERE id = v_bank;
  v_old := pg_temp.bank(v_org, '514000000004', false);
  v_result := settle_bank_account_verification(v_old, 303, true, NULL, 'KL CHESS', true);
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_old;
  IF NOT (v_result->>'already_processed')::boolean OR (v_result->>'is_active')::boolean
     OR v_row.status <> 'pending' OR v_row.checked_at IS NOT NULL THEN
    RAISE EXCEPTION 'V8 FAIL: % / %', v_result, row_to_json(v_row);
  END IF;
  RAISE NOTICE 'V8 PASS — a late verdict for a replaced account changes nothing';

  -- ---- V9 / V10 / V11 / V12: holder names ----------------------------------------------
  v_bank := pg_temp.bank(v_org, '514000000005');
  PERFORM settle_bank_account_verification(v_bank, 404, true);
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF v_row.status <> 'name_mismatch' OR v_row.gateway_bank_holder_name IS NOT NULL THEN
    RAISE EXCEPTION 'V10 FAIL: no p_name_matched made it %', v_row.status;
  END IF;
  v_result := settle_bank_account_verification(v_bank, 404, true, NULL, 'SOMEONE ELSE');
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF (v_result->>'already_processed')::boolean OR v_row.status <> 'name_mismatch'
     OR v_row.gateway_bank_holder_name <> 'SOMEONE ELSE' THEN
    RAISE EXCEPTION 'V9/V11 FAIL: % / %', v_result, row_to_json(v_row);
  END IF;
  v_result := settle_bank_account_verification(v_bank, 404, true, NULL, 'KL CHESS ASSOCIATION', true);
  IF NOT (v_result->>'already_processed')::boolean THEN
    RAISE EXCEPTION 'V11 FAIL: a named name_mismatch was settled again';
  END IF;

  UPDATE organization_bank_accounts SET is_active = false WHERE id = v_bank;
  v_old := v_bank;
  v_bank := pg_temp.bank(v_org, '514000000006');
  PERFORM settle_bank_account_verification(v_bank, 505, false, 'Dormant');
  PERFORM settle_bank_account_verification(v_bank, 505, false, 'Dormant', 'KL CHESS ASSOCIATION');
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF v_row.status <> 'rejected' OR v_row.gateway_bank_holder_name <> 'KL CHESS ASSOCIATION' THEN
    RAISE EXCEPTION 'V12 FAIL: %', row_to_json(v_row);
  END IF;
  RAISE NOTICE 'V9-V12 PASS — holder names held for review, recorded when they arrive';

  -- ---- N1-N4: the name review -----------------------------------------------------------
  UPDATE organization_bank_accounts SET is_active = false WHERE id = v_bank;
  v_bank := pg_temp.bank(v_org, '514000000007');
  PERFORM settle_bank_account_verification(v_bank, 606, true, NULL, 'KL CHESS ASSN');

  BEGIN
    PERFORM review_bank_account_name(v_bank, v_owner, 'confirm', 'Mine');
    RAISE EXCEPTION 'N3 FAIL: an organizer reviewed their own account';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM review_bank_account_name(v_bank, v_admin, 'approve', 'x');
    RAISE EXCEPTION 'N3 FAIL: an unknown action';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM review_bank_account_name(v_bank, v_admin, 'confirm', '  ');
    RAISE EXCEPTION 'N3 FAIL: a blank note';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NOTE_REQUIRED:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM review_bank_account_name(gen_random_uuid(), v_admin, 'confirm', 'x');
    RAISE EXCEPTION 'N3 FAIL: an unknown account';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  BEGIN
    PERFORM review_bank_account_name(v_old, v_admin, 'confirm', 'Old one');
    RAISE EXCEPTION 'N4 FAIL: a superseded account was reviewed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'SUPERSEDED:%' THEN RAISE; END IF;
  END;

  v_result := review_bank_account_name(v_bank, v_admin, 'confirm', 'ASSN is short for Association');
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF v_row.status <> 'verified' OR v_row.reviewed_by <> v_admin OR v_row.reviewed_at IS NULL
     OR v_row.review_note <> 'ASSN is short for Association' THEN
    RAISE EXCEPTION 'N1 FAIL: %', row_to_json(v_row);
  END IF;
  BEGIN
    PERFORM review_bank_account_name(v_bank, v_admin, 'reject', 'Changed my mind');
    RAISE EXCEPTION 'N3 FAIL: a verified account was reviewed again';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NOT_UNDER_REVIEW:%' THEN RAISE; END IF;
  END;

  UPDATE organization_bank_accounts SET is_active = false WHERE id = v_bank;
  v_bank := pg_temp.bank(v_org, '514000000008');
  PERFORM settle_bank_account_verification(v_bank, 707, true, NULL, 'A STRANGER');
  PERFORM review_bank_account_name(v_bank, v_admin, 'reject', 'Not the organization''s account');
  SELECT * INTO v_row FROM organization_bank_accounts WHERE id = v_bank;
  IF v_row.status <> 'rejected' OR v_row.rejection_reason <> 'Not the organization''s account' THEN
    RAISE EXCEPTION 'N2 FAIL: %', row_to_json(v_row);
  END IF;
  RAISE NOTICE 'N1-N4 PASS — the name review confirms, rejects and refuses';

  -- ---- R1: reads ----------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_bank_accounts WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'R1 FAIL: a non-staff creator reads % accounts', v_count;
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM settle_bank_account_verification(v_bank, 1, true, NULL, 'X', true);
    RAISE EXCEPTION 'R1 FAIL: a client settled a verdict';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE authenticated;
    UPDATE organization_bank_accounts SET status = 'verified' WHERE id = v_bank;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RESET ROLE;
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'R1 FAIL: a client updated an account';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN RESET ROLE;
  END;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_bank_accounts WHERE organization_id = v_org;
  RESET ROLE;
  SELECT count(*) - v_count INTO v_count FROM organization_bank_accounts WHERE organization_id = v_org;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'R1 FAIL: the admin misses % accounts', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'R1 PASS — admins read accounts; clients change none';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
