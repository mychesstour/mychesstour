-- =============================================================================
-- Regression test: country codes are ISO 3166-1 alpha-2 (#954).
--
-- Covers:
--   C1  players.nationality takes an upper-case alpha-2 code and
--       refuses a name, an alpha-3 code and lower case
--   C2  tournaments.venue_country does the same
--   C3  tournaments.nationality, the nationality restriction, does the same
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
  v_user := test.account('country-codes@test.local', 'Country', 'Codes');
  UPDATE players SET
      nationality = 'MY'
    WHERE id = test.pid(v_user);

  FOREACH v_bad IN ARRAY ARRAY['Malaysia', 'MYS', 'my', 'M1'] LOOP
    v_ok := false;
    BEGIN
      UPDATE players SET nationality = v_bad WHERE user_id = v_user;
    EXCEPTION WHEN check_violation OR string_data_right_truncation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'C1 FAIL: nationality % was accepted', v_bad;
    END IF;
  END LOOP;
  UPDATE players SET nationality = 'SG' WHERE user_id = v_user;
  RAISE NOTICE 'C1 PASS — nationality is an upper-case alpha-2 code';

  -- ===== C2 ===============================================================
  v_org := test.organization('COUNTRY ORG');
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, nationality
  ) VALUES (
    v_org, 'COUNTRY T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'draft',
    'MY'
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
  FOREACH v_bad IN ARRAY ARRAY['Malaysia', 'MYS', 'my', '12'] LOOP
    v_ok := false;
    BEGIN
      UPDATE tournaments SET nationality = v_bad WHERE id = v_t;
    EXCEPTION WHEN check_violation OR string_data_right_truncation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'C3 FAIL: nationality restriction % was accepted', v_bad;
    END IF;
  END LOOP;
  UPDATE tournaments SET nationality = 'SG' WHERE id = v_t;
  UPDATE tournaments SET nationality = NULL WHERE id = v_t;
  RAISE NOTICE 'C3 PASS — the nationality restriction is an alpha-2 code';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
