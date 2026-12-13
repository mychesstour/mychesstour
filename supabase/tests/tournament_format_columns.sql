-- =============================================================================
-- Regression test: a tournament's format and time control are typed columns
-- (#956).
--
-- Covers:
--   F1  a draft may leave format_type, rounds and pairing_system NULL; the
--       time control defaults to 0 + 0 + 0
--   F2  rounds must be above 0, and each time-control part 0 or more
--   F3  format_type and pairing_system take only their enum values
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs and keeps nothing. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via
-- NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org  uuid;
  v_t    uuid;
  v_row  tournaments;
  v_stmt text;
  v_ok   boolean;
BEGIN
  -- ===== F1 ===============================================================
  INSERT INTO organizations (name, entity_type) VALUES ('FORMAT ORG', 'individual') RETURNING id INTO v_org;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline, entry_fees, max_participants
  ) VALUES (
    v_org, 'FORMAT T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    '{"standard": {"amount_cents": 4000}}', 100
  ) RETURNING * INTO v_row;
  v_t := v_row.id;
  IF v_row.format_type IS NOT NULL OR v_row.rounds IS NOT NULL OR v_row.pairing_system IS NOT NULL
     OR v_row.base_minutes <> 0 OR v_row.increment_seconds <> 0 OR v_row.delay_seconds <> 0 THEN
    RAISE EXCEPTION 'F1 FAIL: a bare draft has format % / % / % and time control % + % + %',
      v_row.format_type, v_row.rounds, v_row.pairing_system,
      v_row.base_minutes, v_row.increment_seconds, v_row.delay_seconds;
  END IF;
  RAISE NOTICE 'F1 PASS — a draft leaves the format unset and the time control at 0';

  -- ===== F2 ===============================================================
  FOREACH v_stmt IN ARRAY ARRAY[
    'UPDATE tournaments SET rounds = 0 WHERE id = $1',
    'UPDATE tournaments SET rounds = -3 WHERE id = $1',
    'UPDATE tournaments SET base_minutes = -1 WHERE id = $1',
    'UPDATE tournaments SET increment_seconds = -1 WHERE id = $1',
    'UPDATE tournaments SET delay_seconds = -1 WHERE id = $1'
  ] LOOP
    v_ok := false;
    BEGIN
      EXECUTE v_stmt USING v_t;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'F2 FAIL: % was accepted', v_stmt;
    END IF;
  END LOOP;
  UPDATE tournaments SET rounds = 9, base_minutes = 90, increment_seconds = 30 WHERE id = v_t;
  RAISE NOTICE 'F2 PASS — rounds above 0, time-control parts 0 or more';

  -- ===== F3 ===============================================================
  FOREACH v_stmt IN ARRAY ARRAY[
    'UPDATE tournaments SET format_type = ''Rapid'' WHERE id = $1',
    'UPDATE tournaments SET format_type = ''bullet'' WHERE id = $1',
    'UPDATE tournaments SET pairing_system = ''Round Robin'' WHERE id = $1'
  ] LOOP
    v_ok := false;
    BEGIN
      EXECUTE v_stmt USING v_t;
    EXCEPTION WHEN invalid_text_representation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'F3 FAIL: % was accepted', v_stmt;
    END IF;
  END LOOP;
  UPDATE tournaments SET format_type = 'rapid', pairing_system = 'round_robin' WHERE id = v_t;
  RAISE NOTICE 'F3 PASS — format_type and pairing_system take only their enum values';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
