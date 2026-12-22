-- =============================================================================
-- Regression test: a tournament's format, time control and restrictions are
-- typed columns (#956, #1102).
--
-- Covers:
--   F1  a draft may leave time_control_category, rounds and format NULL; the
--       time control defaults to 0 + 0 + 0 and nothing is restricted
--   F2  rounds must be above 0, and each time-control part 0 or more
--   F3  format and time_control_category take only their enum values
--   F4  the time control must fit its category, on base minutes plus
--       increment seconds (FIDE's time for 60 moves): blitz 10 or less, rapid
--       over 10 and under 60, classical 60 or more. A draft with no base time
--       yet passes.
--   F5  restrictions: max_rating, min_age and max_age above 0, min_age below
--       max_age, an age needs age_cutoff_date, nationality an upper-case
--       alpha-2 code, gender only its enum values
--   F6  a venue city may not be blank, and publishing needs one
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
  v_org := test.organization('FORMAT ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state,
    start_date, end_date, registration_deadline, max_participants
  ) VALUES (
    v_org, 'FORMAT T', 'Venue', 'Selangor',
    current_date + 30, current_date + 31, now() + interval '20 days', 100
  ) RETURNING * INTO v_row;
  v_t := v_row.id;
  IF v_row.time_control_category IS NOT NULL OR v_row.rounds IS NOT NULL OR v_row.format IS NOT NULL
     OR v_row.base_minutes <> 0 OR v_row.increment_seconds <> 0 OR v_row.delay_seconds <> 0 THEN
    RAISE EXCEPTION 'F1 FAIL: a bare draft has format % / % / % and time control % + % + %',
      v_row.time_control_category, v_row.rounds, v_row.format,
      v_row.base_minutes, v_row.increment_seconds, v_row.delay_seconds;
  END IF;
  IF num_nonnulls(v_row.max_rating, v_row.min_age, v_row.max_age, v_row.age_cutoff_date,
                  v_row.nationality, v_row.gender) <> 0 THEN
    RAISE EXCEPTION 'F1 FAIL: a bare draft has a restriction set';
  END IF;
  RAISE NOTICE 'F1 PASS — a draft leaves the format unset, the time control at 0 and entry open';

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
    'UPDATE tournaments SET time_control_category = ''Classical'' WHERE id = $1',
    'UPDATE tournaments SET time_control_category = ''bullet'' WHERE id = $1',
    'UPDATE tournaments SET format = ''Round Robin'' WHERE id = $1',
    'UPDATE tournaments SET format = ''arena'' WHERE id = $1'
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
  UPDATE tournaments SET time_control_category = 'classical', format = 'round_robin' WHERE id = v_t;
  RAISE NOTICE 'F3 PASS — format and time_control_category take only their enum values';

  -- ===== F4 ===============================================================
  FOREACH v_stmt IN ARRAY ARRAY[
    'UPDATE tournaments SET time_control_category = ''blitz'', base_minutes = 10, increment_seconds = 1 WHERE id = $1',
    'UPDATE tournaments SET time_control_category = ''rapid'', base_minutes = 10, increment_seconds = 0 WHERE id = $1',
    'UPDATE tournaments SET time_control_category = ''rapid'', base_minutes = 45, increment_seconds = 15 WHERE id = $1',
    'UPDATE tournaments SET time_control_category = ''classical'', base_minutes = 50, increment_seconds = 9 WHERE id = $1'
  ] LOOP
    v_ok := false;
    BEGIN
      EXECUTE v_stmt USING v_t;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'F4 FAIL: % was accepted', v_stmt;
    END IF;
  END LOOP;
  UPDATE tournaments SET time_control_category = 'blitz', base_minutes = 3, increment_seconds = 2 WHERE id = v_t;
  UPDATE tournaments SET time_control_category = 'blitz', base_minutes = 10, increment_seconds = 0 WHERE id = v_t;
  UPDATE tournaments SET time_control_category = 'rapid', base_minutes = 10, increment_seconds = 5 WHERE id = v_t;
  UPDATE tournaments SET time_control_category = 'rapid', base_minutes = 45, increment_seconds = 14 WHERE id = v_t;
  UPDATE tournaments SET time_control_category = 'classical', base_minutes = 30, increment_seconds = 30 WHERE id = v_t;
  UPDATE tournaments SET time_control_category = 'blitz', base_minutes = 0, increment_seconds = 30 WHERE id = v_t;
  UPDATE tournaments SET time_control_category = 'classical', base_minutes = 90, increment_seconds = 30 WHERE id = v_t;
  RAISE NOTICE 'F4 PASS — the time control fits its category; a draft with no base time passes';

  -- ===== F5 ===============================================================
  FOREACH v_stmt IN ARRAY ARRAY[
    'UPDATE tournaments SET max_rating = 0 WHERE id = $1',
    'UPDATE tournaments SET min_age = 0, age_cutoff_date = ''2027-01-01'' WHERE id = $1',
    'UPDATE tournaments SET max_age = 0, age_cutoff_date = ''2027-01-01'' WHERE id = $1',
    'UPDATE tournaments SET min_age = 12, max_age = 12, age_cutoff_date = ''2027-01-01'' WHERE id = $1',
    'UPDATE tournaments SET min_age = 14, max_age = 12, age_cutoff_date = ''2027-01-01'' WHERE id = $1',
    'UPDATE tournaments SET max_age = 12 WHERE id = $1',
    'UPDATE tournaments SET min_age = 8 WHERE id = $1',
    'UPDATE tournaments SET nationality = ''my'' WHERE id = $1',
    'UPDATE tournaments SET nationality = ''M1'' WHERE id = $1'
  ] LOOP
    v_ok := false;
    BEGIN
      EXECUTE v_stmt USING v_t;
    EXCEPTION WHEN check_violation THEN
      v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'F5 FAIL: % was accepted', v_stmt;
    END IF;
  END LOOP;
  v_ok := false;
  BEGIN
    UPDATE tournaments SET gender = 'Female' WHERE id = v_t;
  EXCEPTION WHEN invalid_text_representation THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'F5 FAIL: gender ''Female'' was accepted';
  END IF;
  UPDATE tournaments
  SET max_rating = 1800, min_age = 8, max_age = 12, age_cutoff_date = '2027-01-01',
      nationality = 'MY', gender = 'female'
  WHERE id = v_t;
  RAISE NOTICE 'F5 PASS — restriction columns hold only valid restrictions, ages with a cutoff date';

  -- ===== F6 ===============================================================
  v_ok := false;
  BEGIN
    UPDATE tournaments SET venue_city = '  ' WHERE id = v_t;
  EXCEPTION WHEN check_violation THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'F6 FAIL: a blank venue city was accepted';
  END IF;

  v_ok := false;
  BEGIN
    UPDATE tournaments
    SET status = 'published', slug = 'format-t', published_at = now(), registration_closed_at = now() + interval '20 days'
    WHERE id = v_t;
  EXCEPTION WHEN check_violation THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'F6 FAIL: a tournament with no venue city was published';
  END IF;

  UPDATE tournaments
  SET venue_city = 'Petaling Jaya', status = 'published', slug = 'format-t',
      published_at = now(), registration_closed_at = now() + interval '20 days'
  WHERE id = v_t;
  RAISE NOTICE 'F6 PASS — a venue city is never blank, and publishing needs one';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
