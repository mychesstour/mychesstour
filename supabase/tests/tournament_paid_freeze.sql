-- =============================================================================
-- DB regression test for guard_tournament_paid_fields (0118_tournaments_functions.sql):
-- what a player paid for stays editable until the first paid registration, then
-- locks. The column list mirrors the "paid" stage of src/lib/tournaments/edit-policy.ts.
--
-- The trigger once built its list with `v_changed || 'entry_fees'`, which Postgres
-- reads as text[] || text[] and fails with "malformed array literal". Every change
-- to a money field raised that error, including on a draft nobody had paid for.
--
-- Covers:
--   M1  every frozen field can be changed while nothing is paid
--   M2  a pending (unpaid) registration does not lock anything
--   M3  after a paid registration a change is refused, naming the field
--       (here a capacity decrease)
--   M4  re-saving the same value after payment is still allowed
--   M5  non-money fields stay editable after payment
--   M6  dates, region, format, time control, ratings, restriction columns
--       and the age cutoff date lock too
--   M7  name, venue name/city, rounds and the registration deadline stay
--       editable, the deadline only to a later time
--   M8  capacity can still be raised after payment (but M3: not lowered)
--
-- commission_rate is not here: it is fixed from publish, not from the first
-- payment (fix_commission_rate, commission_schedule.sql). Entry fees are frozen
-- by replace_tournament_entry_fees (#1104), prizes by tournament_prizes.
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it persists
-- NOTHING. A failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED"
-- via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org  uuid;
  v_t    uuid;
  v_a    uuid;
  v_b    uuid;
  v_res  jsonb;
BEGIN
  v_org := test.organization('FREEZE ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_a := test.account('freeze-a@test.local', 'A', 'T');
  v_b := test.account('freeze-b@test.local', 'B', 'T');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'FREEZE T', 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;

  -- ===== M1: everything is editable while nothing is paid ===================
  UPDATE tournaments
    SET max_participants = 120, rounds = 7, max_rating = 2000
    WHERE id = v_t;
  UPDATE tournaments SET rounds = 9, max_rating = NULL WHERE id = v_t;
  RAISE NOTICE 'M1 PASS — frozen fields editable before any payment';

  -- ===== M2: an unpaid registration locks nothing ===========================
  v_res := test.create_registration_with_payment(test.pid(v_a), v_t, 'standard', 10000);
  UPDATE tournaments SET max_participants = 110 WHERE id = v_t;
  RAISE NOTICE 'M2 PASS — a pending payment does not freeze money fields';

  -- ===== M3: the first paid registration freezes them =======================
  PERFORM test.settle_registration_payment((v_res->>'payment_id')::bigint, true, 10000);
  BEGIN
    UPDATE tournaments SET max_participants = 90 WHERE id = v_t;
    RAISE EXCEPTION 'M3 FAIL: max_participants changed after a player paid';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'M3 FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE '%these fields are locked: max_participants (can only increase)%' THEN
      RAISE EXCEPTION 'M3 FAIL: unexpected error: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'M3 PASS — capacity decrease refused after payment, naming the field';

  -- ===== M4: an unchanged value is not a change =============================
  UPDATE tournaments SET max_participants = 110 WHERE id = v_t;
  RAISE NOTICE 'M4 PASS — re-saving the same value is allowed';

  -- ===== M5: everything else stays editable =================================
  UPDATE tournaments SET description = 'Now with parking' WHERE id = v_t;
  RAISE NOTICE 'M5 PASS — non-money fields stay editable';

  -- ===== M6: when, where, what and who also lock ============================
  DECLARE
    v_case record;
  BEGIN
    FOR v_case IN
      SELECT * FROM (VALUES
        ('start_date',    'UPDATE tournaments SET start_date = start_date + 1 WHERE id = $1'),
        ('end_date',      'UPDATE tournaments SET end_date = end_date + 1 WHERE id = $1'),
        ('venue_country', 'UPDATE tournaments SET venue_country = ''SG'' WHERE id = $1'),
        ('venue_state',   'UPDATE tournaments SET venue_state = ''Johor'' WHERE id = $1'),
        ('timezone',      'UPDATE tournaments SET timezone = ''Asia/Jakarta'' WHERE id = $1'),
        ('format',        'UPDATE tournaments SET format = ''knockout'' WHERE id = $1'),
        ('time_control',  'UPDATE tournaments SET base_minutes = 120, increment_seconds = 0 WHERE id = $1'),
        ('time_control',  'UPDATE tournaments SET time_control_category = ''rapid'', base_minutes = 15, increment_seconds = 10 WHERE id = $1'),
        ('is_fide_rated', 'UPDATE tournaments SET is_fide_rated = NOT is_fide_rated WHERE id = $1'),
        ('is_national_rated', 'UPDATE tournaments SET is_national_rated = NOT is_national_rated WHERE id = $1'),
        ('restrictions',  'UPDATE tournaments SET max_rating = 1600 WHERE id = $1'),
        ('restrictions',  'UPDATE tournaments SET gender = ''female'' WHERE id = $1'),
        ('restrictions',  'UPDATE tournaments SET nationality = ''MY'' WHERE id = $1'),
        ('restrictions',  'UPDATE tournaments SET max_age = 12, age_cutoff = ''january_1'' WHERE id = $1'),
        ('age_cutoff', 'UPDATE tournaments SET age_cutoff = ''january_1'' WHERE id = $1')
      ) AS c(field, stmt)
    LOOP
      BEGIN
        EXECUTE v_case.stmt USING v_t;
        RAISE EXCEPTION 'M6 FAIL: % changed after a player paid', v_case.field;
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM LIKE 'M6 FAIL%' THEN RAISE; END IF;
        IF SQLERRM NOT LIKE '%these fields are locked: ' || v_case.field || '%' THEN
          RAISE EXCEPTION 'M6 FAIL (%): unexpected error: %', v_case.field, SQLERRM;
        END IF;
      END;
    END LOOP;
  END;
  RAISE NOTICE 'M6 PASS — dates, region, format, ratings and eligibility locked after payment';

  -- ===== M7: cosmetic fields, rounds and the deadline stay editable =========
  UPDATE tournaments
    SET name = 'FREEZE T (renamed)',
        rounds = 7,
        venue_name = 'Hall B',
        venue_city = 'Klang',
        registration_deadline = now() + interval '21 days',
        registration_closed_at = now() + interval '21 days'
    WHERE id = v_t;
  BEGIN
    UPDATE tournaments SET registration_deadline = now() + interval '19 days' WHERE id = v_t;
    RAISE EXCEPTION 'M7 FAIL: a published deadline moved earlier';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'REGISTRATION_DEADLINE_EARLIER%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'M7 PASS — cosmetic fields, rounds and the deadline stay editable';

  -- ===== M8: capacity can still grow ========================================
  UPDATE tournaments SET max_participants = 150 WHERE id = v_t;
  IF (SELECT max_participants FROM tournaments WHERE id = v_t) <> 150 THEN
    RAISE EXCEPTION 'M8 FAIL: capacity raise did not land';
  END IF;
  -- ...and the raise is the new floor.
  BEGIN
    UPDATE tournaments SET max_participants = 140 WHERE id = v_t;
    RAISE EXCEPTION 'M8 FAIL: capacity lowered after a raise';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'M8 FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE '%max_participants (can only increase)%' THEN
      RAISE EXCEPTION 'M8 FAIL: unexpected error: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'M8 PASS — capacity can be raised after payment, never lowered';

  -- ===== M9: no limit is the highest capacity ===============================
  UPDATE tournaments SET max_participants = NULL WHERE id = v_t;
  BEGIN
    UPDATE tournaments SET max_participants = 500 WHERE id = v_t;
    RAISE EXCEPTION 'M9 FAIL: a limit was added after a player paid';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'M9 FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE '%max_participants (can only increase)%' THEN
      RAISE EXCEPTION 'M9 FAIL: unexpected error: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'M9 PASS — after payment the limit can be removed, not added';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
