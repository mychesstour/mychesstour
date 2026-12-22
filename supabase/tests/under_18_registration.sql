-- =============================================================================
-- Regression test: a self-managed account whose holder is under 18 can't
-- register (#711).
--
-- Covers:
--   U1  self_managed_minor: true for a self account under 18 today in
--       Malaysia; false for an adult, someone turning 18 today, a self account
--       with no date of birth, a managed account, and an unknown user
--   U2  create_registration_with_payment refuses an under-18 self-managed
--       participant with UNDER_18, even when someone else pays, and creates
--       nothing
--   U3  a managed (dependent) participant under 18 registers, paid by their
--       guardian
--   U4  an adult, and a self account with no date of birth, register
--   U5  start_new_payment_attempt refuses a retry once an under-18 date of
--       birth was written another way, and leaves the registration as it was
--
-- Since #714 a payer other than the participant needs an active guardianship
-- of them, so the guardian in U3 has one.
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_today      date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_org        uuid;
  v_tournament uuid;
  v_adult      uuid;
  v_minor      uuid;
  v_eighteen   uuid;
  v_almost     uuid;
  v_no_dob     uuid;
  v_dependent  uuid;
  v_guardian   uuid;
  v_late       uuid;
  v_res        jsonb;
  v_reg        uuid;
  v_pay        uuid;
  v_status     text;
  v_count      integer;
BEGIN
  -- ---- fixtures -----------------------------------------------------------
  INSERT INTO organizations (name, entity_type) VALUES ('UNDER 18 ORG', 'individual') RETURNING id INTO v_org;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'UNDER 18 T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_tournament;

  v_adult := test.account('u18-adult@test.local', 'Ada', 'Adult', gen_random_uuid());
  v_minor := test.account('u18-minor@test.local', 'Mia', 'Minor', gen_random_uuid());
  v_eighteen := test.account('u18-eighteen@test.local', 'Ed', 'Eighteen', gen_random_uuid());
  v_almost := test.account('u18-almost@test.local', 'Al', 'Almost', gen_random_uuid());
  v_no_dob := test.account('u18-nodob@test.local', 'Nod', 'Ob', gen_random_uuid());
  v_guardian := test.account('u18-guardian@test.local', 'Gus', 'Guardian', gen_random_uuid());
  v_late := test.account('u18-late@test.local', 'Lee', 'Late', gen_random_uuid());
  v_dependent := test.dependent('Dee', 'Dependent');

  UPDATE player_details d SET date_of_birth = v.date_of_birth
    FROM (VALUES
      (v_adult,     date '1990-01-01'),
      (v_minor,     (v_today - interval '15 years')::date),
      (v_eighteen,  (v_today - interval '18 years')::date),
      (v_almost,    (v_today - interval '18 years')::date + 1),
      (v_no_dob,    NULL),
      (v_guardian,  date '1980-01-01'),
      (v_late,      NULL),
      (v_dependent, (v_today - interval '10 years')::date)
    ) AS v(user_id, date_of_birth)
    WHERE d.player_id = test.pid(v.user_id) AND v.date_of_birth IS NOT NULL;

  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship,
                             basis, terms_version, terms_accepted_at)
    VALUES (v_guardian, test.pid(v_dependent), 'parent', 'minor', '2026-11-24', now());

  -- ===== U1 ===============================================================
  IF NOT self_managed_minor(test.pid(v_minor)) OR NOT self_managed_minor(test.pid(v_almost)) THEN
    RAISE EXCEPTION 'U1 FAIL: an under-18 self account was not flagged';
  END IF;
  IF self_managed_minor(test.pid(v_adult)) OR self_managed_minor(test.pid(v_eighteen))
     OR self_managed_minor(test.pid(v_no_dob)) OR self_managed_minor(test.pid(v_dependent))
     OR self_managed_minor(gen_random_uuid()) THEN
    RAISE EXCEPTION 'U1 FAIL: flagged an adult, an 18th birthday, no DOB, a dependent or nobody';
  END IF;
  RAISE NOTICE 'U1 PASS: self_managed_minor';

  -- ===== U2 ===============================================================
  BEGIN
    PERFORM test.create_registration_with_payment(test.pid(v_minor), v_tournament, 'standard', 10000);
    RAISE EXCEPTION 'U2 FAIL: an under-18 self-managed account registered';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'UNDER_18%' THEN RAISE EXCEPTION 'U2 FAIL: got %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM test.create_registration_with_payment(test.pid(v_almost), v_tournament, 'standard', 10000, v_guardian);
    RAISE EXCEPTION 'U2 FAIL: an under-18 self-managed account registered with someone else paying';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'UNDER_18%' THEN RAISE EXCEPTION 'U2 FAIL: got %', SQLERRM; END IF;
  END;
  SELECT count(*) INTO v_count FROM registrations WHERE player_id IN (test.pid(v_minor), test.pid(v_almost));
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'U2 FAIL: a refused registration left % rows', v_count;
  END IF;
  RAISE NOTICE 'U2 PASS: an under-18 self-managed participant is refused';

  -- ===== U3 ===============================================================
  v_res := test.create_registration_with_payment(test.pid(v_dependent), v_tournament, 'standard', 10000, v_guardian);
  IF NOT EXISTS (SELECT 1 FROM registrations
                 WHERE id = (v_res->>'registration_id')::uuid AND player_id = test.pid(v_dependent)) THEN
    RAISE EXCEPTION 'U3 FAIL: the dependent was not registered';
  END IF;
  RAISE NOTICE 'U3 PASS: a managed dependent under 18 registers';

  -- ===== U4 ===============================================================
  PERFORM test.create_registration_with_payment(test.pid(v_adult), v_tournament, 'standard', 10000);
  PERFORM test.create_registration_with_payment(test.pid(v_eighteen), v_tournament, 'standard', 10000);
  PERFORM test.create_registration_with_payment(test.pid(v_no_dob), v_tournament, 'standard', 10000);
  RAISE NOTICE 'U4 PASS: adults and accounts with no date of birth register';

  -- ===== U5 ===============================================================
  v_res := test.create_registration_with_payment(test.pid(v_late), v_tournament, 'standard', 10000);
  v_reg := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::uuid;
  PERFORM test.settle_registration_payment(v_pay, false);
  UPDATE player_details SET date_of_birth = (v_today - interval '16 years')::date
    WHERE player_id = test.pid(v_late);

  BEGIN
    PERFORM test.start_new_payment_attempt(v_reg, 'standard', 10000);
    RAISE EXCEPTION 'U5 FAIL: a retry went through for an under-18 self-managed account';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'UNDER_18%' THEN RAISE EXCEPTION 'U5 FAIL: got %', SQLERRM; END IF;
  END;
  SELECT status INTO v_status FROM registrations WHERE id = v_reg;
  SELECT count(*) INTO v_count FROM payments WHERE registration_id = v_reg;
  IF v_status <> 'failed_payment' OR v_count <> 1 THEN
    RAISE EXCEPTION 'U5 FAIL: a refused retry changed the registration (%, % payments)', v_status, v_count;
  END IF;
  RAISE NOTICE 'U5 PASS: a retry is refused once the date of birth says under 18';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
