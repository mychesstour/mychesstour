-- =============================================================================
-- Regression test for audit-snapshot redaction (#516, docs/wiki/audit-logs.md).
--
-- audit_trigger_func (003_functions_triggers.sql) writes full row snapshots into
-- audit_logs, a table retained far longer than the rows it mirrors. Sensitive
-- columns must be masked on the way in (numbers to a last-4 suffix, filenames
-- and paths to an accepted extension) — enough to answer
-- "did this value change?", never enough to reconstruct the secret.
--
-- Covers:
--   R1  redact_jsonb_columns masks listed keys, leaves the rest untouched, and
--       is idempotent
--   R2  INSERT on organization_bank_accounts redacts account_number in new_data
--   R3  UPDATE redacts BOTH old_data and new_data (the old value is the one
--       that would otherwise sit in the log forever)
--   R4  oku_verifications.document_path is left out of the snapshot
--       altogether: it is a capability-bearing storage path to health data
--   R5  NULL stays NULL, so "cleared" is still distinguishable from "set"
--   R6  a non-redacted table (organizations) is unaffected
--   R7  organization_documents.original_filename is redacted (#503): the
--       uploader names the file, and an identity document's name often
--       carries an IC number
--   R8  filenames and paths keep ONLY an accepted extension, never "the last
--       4 characters": a name with no extension, or one whose "extension" is
--       really the end of an IC number, masks to a bare '****'
--   R9  token_hash on organization_invitations (#470), helper_invitations and
--       account_handover is masked to its last 4 characters; the address and
--       the rest of the row are kept
--   R10 player_details.id_hash is masked to its last 4 characters (#1037); the
--       document's type, country and last 4 are kept
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it builds
-- throwaway fixtures and persists NOTHING. A failing assertion RAISEs (and rolls
-- back); on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user  uuid;
  v_bank  uuid;
  v_name  text;
  v_org   uuid;
  v_tour  uuid;
  v_got   text;
  v_json  jsonb;
BEGIN
  -- ---- R1: the helper in isolation ----------------------------------------
  v_json := redact_jsonb_columns(
    '{"bank_account_number": "1234567890", "bank_name": "Maybank", "rating": 1800}'::jsonb,
    ARRAY['bank_account_number']
  );

  IF v_json ->> 'bank_account_number' <> '****7890' THEN
    RAISE EXCEPTION 'R1 FAIL: masked value=% (expected ****7890)', v_json ->> 'bank_account_number';
  END IF;
  IF v_json ->> 'bank_name' <> 'Maybank' THEN
    RAISE EXCEPTION 'R1 FAIL: unlisted key was altered (bank_name=%)', v_json ->> 'bank_name';
  END IF;
  -- Non-string values must survive as their original JSON type, not be
  -- stringified — a snapshot that changes types is a broken snapshot.
  IF jsonb_typeof(v_json -> 'rating') <> 'number' THEN
    RAISE EXCEPTION 'R1 FAIL: numeric key changed type to %', jsonb_typeof(v_json -> 'rating');
  END IF;
  -- Re-applying it is a no-op, including for a value shorter than 4 characters
  -- (a value already in masked form is left alone).
  v_json := '{"a": "1234567890", "b": "ab", "c": null}'::jsonb;
  IF redact_jsonb_columns(redact_jsonb_columns(v_json, ARRAY['a','b','c']), ARRAY['a','b','c'])
     IS DISTINCT FROM redact_jsonb_columns(v_json, ARRAY['a','b','c']) THEN
    RAISE EXCEPTION 'R1 FAIL: redacting twice differs from redacting once (%)',
      redact_jsonb_columns(redact_jsonb_columns(v_json, ARRAY['a','b','c']), ARRAY['a','b','c']);
  END IF;
  -- ...but a raw value that merely starts with four stars is still masked.
  v_json := redact_jsonb_columns('{"f": "****MyKad_880101-14-5678.pdf"}'::jsonb, ARRAY['f']);
  IF v_json ->> 'f' <> '****.pdf' THEN
    RAISE EXCEPTION 'R1 FAIL: star-prefixed raw value slipped through as %', v_json ->> 'f';
  END IF;
  RAISE NOTICE 'R1 PASS — helper masks listed keys only, preserves types, is idempotent';

  -- ---- fixtures (service role: RLS not enforced) --------------------------
  v_user := test.account('redaction@test.local', 'R', 'T', gen_random_uuid());

  v_org := test.organization('REDACTION ORG');

  -- ---- R2: INSERT redacts new_data ----------------------------------------
  INSERT INTO organization_bank_accounts (
    organization_id, bank_name, bank_code, account_holder, account_number
  ) VALUES (v_org, 'Maybank', 'MBBEMYKL', 'REDACTION ORG', '1234567890')
  RETURNING id INTO v_bank;

  SELECT new_data ->> 'account_number' INTO v_got
  FROM audit_logs
  WHERE table_name = 'organization_bank_accounts' AND record_id = v_bank::text AND action = 'INSERT';

  IF v_got IS DISTINCT FROM '****7890' THEN
    RAISE EXCEPTION 'R2 FAIL: new_data.account_number=% (expected ****7890)', v_got;
  END IF;
  RAISE NOTICE 'R2 PASS — INSERT snapshot redacted';

  -- ---- R3: UPDATE redacts old_data as well as new_data --------------------
  UPDATE organization_bank_accounts SET account_number = '9876543210' WHERE id = v_bank;

  SELECT old_data ->> 'account_number' INTO v_got
  FROM audit_logs
  WHERE table_name = 'organization_bank_accounts' AND record_id = v_bank::text AND action = 'UPDATE'
  ORDER BY id DESC LIMIT 1;

  IF v_got IS DISTINCT FROM '****7890' THEN
    RAISE EXCEPTION 'R3 FAIL: old_data.account_number=% (expected ****7890 — the superseded value must not be retained in full)', v_got;
  END IF;

  SELECT new_data ->> 'account_number' INTO v_got
  FROM audit_logs
  WHERE table_name = 'organization_bank_accounts' AND record_id = v_bank::text AND action = 'UPDATE'
  ORDER BY id DESC LIMIT 1;

  IF v_got IS DISTINCT FROM '****3210' THEN
    RAISE EXCEPTION 'R3 FAIL: new_data.account_number=% (expected ****3210)', v_got;
  END IF;

  -- Nothing anywhere in the audit trail may hold the full number.
  IF EXISTS (
    SELECT 1 FROM audit_logs
    WHERE old_data::text LIKE '%1234567890%' OR new_data::text LIKE '%1234567890%'
       OR old_data::text LIKE '%9876543210%' OR new_data::text LIKE '%9876543210%'
  ) THEN
    RAISE EXCEPTION 'R3 FAIL: a full account number survives somewhere in audit_logs';
  END IF;
  RAISE NOTICE 'R3 PASS — UPDATE redacts both sides, no full number anywhere';

  -- ---- R4: the OKU card's path is left out --------------------------------
  PERFORM record_sensitive_data_consent(test.pid(v_user), 'health', true, p_version => '2026-11-19');
  INSERT INTO oku_verifications (player_id, document_path, submitted_by)
  VALUES (test.pid(v_user), 'players/' || test.pid(v_user)::text || '/oku/secret-card.pdf', v_user);

  SELECT new_data INTO v_json
  FROM audit_logs
  WHERE table_name = 'oku_verifications' AND record_id = test.pid(v_user)::text AND action = 'INSERT'
  ORDER BY id DESC LIMIT 1;

  IF v_json IS NULL OR v_json ? 'document_path' OR v_json ->> 'status' <> 'pending' THEN
    RAISE EXCEPTION 'R4 FAIL: oku_verifications snapshot is %', v_json;
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE new_data::text LIKE '%secret-card%' OR old_data::text LIKE '%secret-card%') THEN
    RAISE EXCEPTION 'R4 FAIL: the OKU card''s path survives in audit_logs';
  END IF;
  RAISE NOTICE 'R4 PASS — the OKU card path never reaches the log';

  -- ---- R5: NULL stays NULL ------------------------------------------------
  INSERT INTO organization_documents (organization_id, storage_path, original_filename)
    VALUES (v_org, 'organizations/' || v_org::text || '/documents/blank.pdf', NULL);

  SELECT new_data -> 'original_filename' INTO v_json
  FROM audit_logs
  WHERE table_name = 'organization_documents' AND organization_id = v_org AND action = 'INSERT'
  ORDER BY id DESC LIMIT 1;

  IF jsonb_typeof(v_json) <> 'null' THEN
    RAISE EXCEPTION 'R5 FAIL: an empty column recorded as % (expected JSON null)', jsonb_typeof(v_json);
  END IF;
  RAISE NOTICE 'R5 PASS — empty distinguishable from set';

  -- ---- R6: unlisted tables are untouched ----------------------------------
  SELECT new_data ->> 'name' INTO v_name
  FROM audit_logs
  WHERE table_name = 'organizations' AND record_id = v_org::text AND action = 'INSERT';

  IF v_name IS DISTINCT FROM 'REDACTION ORG' THEN
    RAISE EXCEPTION 'R6 FAIL: organizations snapshot was altered (name=%)', v_name;
  END IF;
  RAISE NOTICE 'R6 PASS — non-redacted tables unaffected';

  -- ---- R7: original_filename is redacted ----------------------------------
  INSERT INTO organization_documents (organization_id, storage_path, original_filename)
    VALUES (v_org, 'organizations/' || v_org::text || '/documents/id.pdf', 'MyKad_880101-14-5678.pdf');

  SELECT new_data ->> 'original_filename' INTO v_got
  FROM audit_logs
  WHERE table_name = 'organization_documents' AND organization_id = v_org AND action = 'INSERT'
  ORDER BY id DESC LIMIT 1;

  IF v_got IS DISTINCT FROM '****.pdf' THEN
    RAISE EXCEPTION 'R7 FAIL: original_filename=% (expected ****.pdf)', v_got;
  END IF;
  IF EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'organization_documents' AND organization_id = v_org
      AND new_data::text LIKE '%880101%'
  ) THEN
    RAISE EXCEPTION 'R7 FAIL: the IC number in the filename survives in audit_logs';
  END IF;
  RAISE NOTICE 'R7 PASS — uploaded filename redacted to its extension';

  -- ---- R8: only an accepted extension survives ---------------------------
  -- The last-4 rule would keep '5678' from each of the first two.
  v_json := redact_jsonb_filenames(
    '{"a": "MyKad 880101-14-5678", "b": "880101-14.5678", "c": "Scan.JPEG",
      "d": "users/x/org-kyb/880101145678", "e": "id.pdf.exe", "f": null, "g": "keep"}'::jsonb,
    ARRAY['a', 'b', 'c', 'd', 'e', 'f']
  );
  IF v_json ->> 'a' <> '****' OR v_json ->> 'b' <> '****' OR v_json ->> 'd' <> '****'
     OR v_json ->> 'e' <> '****' THEN
    RAISE EXCEPTION 'R8 FAIL: a name without an accepted extension kept characters: %', v_json;
  END IF;
  IF v_json ->> 'c' <> '****.jpeg' THEN
    RAISE EXCEPTION 'R8 FAIL: accepted extension not kept (lower-cased): %', v_json ->> 'c';
  END IF;
  IF jsonb_typeof(v_json -> 'f') <> 'null' OR v_json ->> 'g' <> 'keep' THEN
    RAISE EXCEPTION 'R8 FAIL: NULL or an unlisted key was altered: %', v_json;
  END IF;
  IF redact_jsonb_filenames(v_json, ARRAY['a', 'b', 'c', 'd', 'e', 'f']) IS DISTINCT FROM v_json THEN
    RAISE EXCEPTION 'R8 FAIL: redacting a filename twice changed it';
  END IF;

  -- And through the trigger, for both an uploaded name and a storage path.
  INSERT INTO organization_documents (organization_id, storage_path, original_filename)
    VALUES (v_org, 'organizations/' || v_org::text || '/documents/990202-10-4321', 'IC 990202-10-4321');
  IF EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'organization_documents' AND organization_id = v_org
      AND (new_data ->> 'storage_path' LIKE '%4321%'
           OR new_data ->> 'original_filename' LIKE '%4321%')
  ) THEN
    RAISE EXCEPTION 'R8 FAIL: trailing IC digits survive in an organization_documents snapshot';
  END IF;
  RAISE NOTICE 'R8 PASS — filenames and paths keep only an accepted extension';

  -- ---- R9: invitation token hashes ----------------------------------------
  -- The full trigger path (create, re-send, revoke) is scenario I17 in
  -- supabase/tests/organization_invitations.sql; this is the column list.
  FOREACH v_name IN ARRAY ARRAY['organization_invitations', 'helper_invitations', 'account_handover'] LOOP
    v_json := redact_audit_snapshot(v_name, jsonb_build_object(
      'token_hash', encode(sha256('r9-token'::bytea), 'hex'),
      'target_email', 'r9@test.local',
      'status', 'pending'
    ));
    IF v_json ->> 'token_hash' <> '****' || right(encode(sha256('r9-token'::bytea), 'hex'), 4) THEN
      RAISE EXCEPTION 'R9 FAIL: % token_hash=% (expected masked to the last 4)', v_name, v_json ->> 'token_hash';
    END IF;
    IF v_json ->> 'target_email' <> 'r9@test.local' OR v_json ->> 'status' <> 'pending' THEN
      RAISE EXCEPTION 'R9 FAIL: % an unlisted key was altered: %', v_name, v_json;
    END IF;
  END LOOP;
  RAISE NOTICE 'R9 PASS — invitation token hashes are masked';

  -- ---- R10: identity documents (#1037) ------------------------------------
  UPDATE player_details
     SET id_type = 'nric', id_country = 'MY',
         id_hash = test.id_hash('r10'), id_last4 = '5678'
   WHERE player_id = test.player_of(v_user);
  SELECT new_data INTO v_json
    FROM audit_logs
   WHERE table_name = 'player_details'
     AND record_id = test.player_of(v_user)::text
     AND new_data ->> 'id_type' IS NOT NULL
   ORDER BY id DESC
   LIMIT 1;
  IF v_json ->> 'id_hash' IS DISTINCT FROM '****' || right(test.id_hash('r10'), 4) THEN
    RAISE EXCEPTION 'R10 FAIL: id_hash=% (expected masked to the last 4)', v_json ->> 'id_hash';
  END IF;
  IF v_json ->> 'id_country' <> 'MY' OR v_json ->> 'id_last4' <> '5678' THEN
    RAISE EXCEPTION 'R10 FAIL: an unlisted key was altered: %', v_json;
  END IF;
  RAISE NOTICE 'R10 PASS — the identity document hash is masked';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
