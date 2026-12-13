-- =============================================================================
-- Regression test: country codes are ISO 3166-1 alpha-2 (#954).
--
-- Covers:
--   C1  player_profiles.nationality takes an upper-case alpha-2 code and
--       refuses a name, an alpha-3 code and lower case
--   C2  tournaments.venue_country does the same
--   C3  a nationality item in tournaments.restrictions must carry an
--       upper-case alpha-2 string; other items are left alone
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs and keeps nothing. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via
-- NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_user  uuid;
  v_org   uuid;
  v_t     uuid;
  v_bad   text;
  v_ok    boolean;
BEGIN
  -- ===== C1 ===============================================================
  INSERT INTO users (email, first_name, last_name)
    VALUES ('country-codes@test.local', 'Country', 'Codes') RETURNING id INTO v_user;
  INSERT INTO player_profiles (user_id, nationality) VALUES (v_user, 'MY');

  FOREACH v_bad IN ARRAY ARRAY['Malaysia', 'MYS', 'my', 'M1'] LOOP
    v_ok := false;
    BEGIN
      UPDATE player_profiles SET nationality = v_bad WHERE user_id = v_user;
    EXCEPTION WHEN check_violation OR string_data_right_truncation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'C1 FAIL: nationality % was accepted', v_bad;
    END IF;
  END LOOP;
  UPDATE player_profiles SET nationality = 'SG' WHERE user_id = v_user;
  RAISE NOTICE 'C1 PASS — nationality is an upper-case alpha-2 code';

  -- ===== C2 ===============================================================
  INSERT INTO organizations (name, entity_type) VALUES ('COUNTRY ORG', 'individual') RETURNING id INTO v_org;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, restrictions
  ) VALUES (
    v_org, 'COUNTRY T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 4000}}',
    100, 'draft',
    '[{"type":"nationality","value":"MY"},{"type":"age","max":20}]'
  ) RETURNING id INTO v_t;
  IF (SELECT venue_country FROM tournaments WHERE id = v_t) <> 'MY' THEN
    RAISE EXCEPTION 'C2 FAIL: venue_country did not default to MY';
  END IF;

  FOREACH v_bad IN ARRAY ARRAY['Malaysia', 'MYS', 'my'] LOOP
    v_ok := false;
    BEGIN
      UPDATE tournaments SET venue_country = v_bad WHERE id = v_t;
    EXCEPTION WHEN check_violation OR string_data_right_truncation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'C2 FAIL: venue_country % was accepted', v_bad;
    END IF;
  END LOOP;
  RAISE NOTICE 'C2 PASS — venue_country is an upper-case alpha-2 code';

  -- ===== C3 ===============================================================
  FOREACH v_bad IN ARRAY ARRAY[
    '[{"type":"nationality","value":"Malaysia"}]',
    '[{"type":"nationality","value":"my"}]',
    '[{"type":"age","max":20},{"type":"nationality","value":"MYS"}]',
    '[{"type":"nationality","value":12}]'
  ] LOOP
    v_ok := false;
    BEGIN
      UPDATE tournaments SET restrictions = v_bad::jsonb WHERE id = v_t;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'C3 FAIL: restrictions % were accepted', v_bad;
    END IF;
  END LOOP;
  UPDATE tournaments
     SET restrictions = '[{"type":"nationality","value":"SG"},{"type":"gender","value":"female"}]'
   WHERE id = v_t;
  UPDATE tournaments SET restrictions = NULL WHERE id = v_t;
  RAISE NOTICE 'C3 PASS — nationality restrictions carry an alpha-2 code';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
