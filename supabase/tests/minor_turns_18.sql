-- =============================================================================
-- Regression test: a minor dependent turns 18 (#721: the age-out functions in
-- 0058_guardianships_functions.sql, assert_payer_acts_for in
-- 0155_checkout_attempts_functions.sql).
--
-- Covers:
--   A1  minor_guardianship_aged_out: true from the 18th birthday, only on the
--       'minor' basis, never without a date of birth
--   A2  checkout: a guardian can't register an aged-out minor or start a new
--       payment attempt for them (AGED_OUT, 42501), and nothing is written; a
--       17-year-old still registers
--   A3  consent: a guardian's grant for an aged-out minor is refused; their
--       withdrawal is still recorded
--   N1  claim_guardianship_age_out_notices: an upcoming birthday and a passed
--       one each get one notice, once; outside the window, other bases and
--       revoked guardianships get none; access_ends_on = birthday + grace
--   E1  end_aged_out_minor_guardianships: revokes a guardianship whose grace
--       period is over and records the 'ended' notice; leaves one still in
--       grace, and one with a pending handover claim; an expired claim
--       doesn't hold it
--   R1  a notice whose email failed is sent again (#964): the job deletes its
--       row, and the next run returns it once more, the ended stage included;
--       a guardianship revoked by hand while the player was a minor never gets
--       an ended notice
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

-- Nobody turns 18 on a 29 February (18 years after a leap year is never one),
-- so for a coming one this is the day after.
CREATE FUNCTION pg_temp.dob_turning_18_in(p_days integer) RETURNS date
LANGUAGE sql AS $$
  SELECT (d - interval '18 years')::date
         + CASE WHEN p_days > 0 AND to_char(d, 'MM-DD') = '02-29' THEN 1 ELSE 0 END
  FROM (SELECT current_date + p_days AS d) t;
$$;

CREATE FUNCTION pg_temp.dependent(p_name text, p_dob date) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  v_id := test.dependent(p_name, 'Dependent');
  UPDATE player_details SET date_of_birth = p_dob
    WHERE player_id = test.pid(v_id);
  RETURN v_id;
END $$;

CREATE FUNCTION pg_temp.guard(p_guardian uuid, p_dependent uuid, p_basis guardianship_basis DEFAULT 'minor')
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship,
                             basis, authorisation_method)
    VALUES (p_guardian, test.pid(p_dependent), CASE WHEN p_basis = 'minor' THEN 'parent' ELSE 'carer' END::guardianship_relationship, p_basis, CASE WHEN p_basis = 'minor' THEN NULL ELSE 'guardian_attestation' END::guardianship_authorisation_method)
    RETURNING id INTO v_id;
  RETURN v_id;
END $$;

DO $$
DECLARE
  v_guardian  uuid;
  v_org       uuid;
  v_t         uuid;
  v_adult18   uuid;  -- turned 18 today
  v_seventeen uuid;  -- turns 18 tomorrow
  v_soon      uuid;  -- turns 18 in 10 days
  v_far       uuid;  -- turns 18 in 60 days
  v_helped    uuid;  -- authorised basis, turns 18 in 10 days
  v_revoked   uuid;  -- revoked guardianship, turns 18 in 10 days
  v_grace     uuid;  -- turned 18 ten days ago
  v_over      uuid;  -- turned 18 forty days ago
  v_claiming  uuid;  -- turned 18 forty days ago, pending handover claim
  v_lapsed    uuid;  -- turned 18 forty days ago, expired handover claim
  v_handoff   uuid;  -- turned 18 forty days ago, revoked by hand at 17
  g_adult18   uuid;
  g_soon      uuid;
  g_grace     uuid;
  g_over      uuid;
  g_claiming  uuid;
  g_lapsed    uuid;
  v_reg       uuid;
  v_err       text;
  v_count     integer;
  v_row       record;
BEGIN
  -- ---- fixtures -----------------------------------------------------------
  v_guardian := test.account('mt18-guardian@test.local', 'Gwen', 'Guardian', gen_random_uuid());

  v_adult18   := pg_temp.dependent('Adam',  pg_temp.dob_turning_18_in(0));
  v_seventeen := pg_temp.dependent('Sean',  pg_temp.dob_turning_18_in(1));
  v_soon      := pg_temp.dependent('Sara',  pg_temp.dob_turning_18_in(10));
  v_far       := pg_temp.dependent('Faris', pg_temp.dob_turning_18_in(60));
  v_helped    := pg_temp.dependent('Hani',  pg_temp.dob_turning_18_in(10));
  v_revoked   := pg_temp.dependent('Rina',  pg_temp.dob_turning_18_in(10));
  v_grace     := pg_temp.dependent('Gina',  pg_temp.dob_turning_18_in(-10));
  v_over      := pg_temp.dependent('Omar',  pg_temp.dob_turning_18_in(-40));
  v_claiming  := pg_temp.dependent('Cali',  pg_temp.dob_turning_18_in(-40));
  v_lapsed    := pg_temp.dependent('Lina',  pg_temp.dob_turning_18_in(-40));
  v_handoff   := pg_temp.dependent('Hugo',  pg_temp.dob_turning_18_in(-40));

  g_adult18  := pg_temp.guard(v_guardian, v_adult18);
  PERFORM pg_temp.guard(v_guardian, v_seventeen);
  g_soon     := pg_temp.guard(v_guardian, v_soon);
  PERFORM pg_temp.guard(v_guardian, v_far);
  PERFORM pg_temp.guard(v_guardian, v_helped, 'authorised');
  PERFORM pg_temp.guard(v_guardian, v_revoked);
  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE dependent_player_id = test.pid(v_revoked);
  g_grace    := pg_temp.guard(v_guardian, v_grace);
  g_over     := pg_temp.guard(v_guardian, v_over);
  g_claiming := pg_temp.guard(v_guardian, v_claiming);
  g_lapsed   := pg_temp.guard(v_guardian, v_lapsed);
  PERFORM pg_temp.guard(v_guardian, v_handoff);
  UPDATE guardianships
     SET status = 'revoked', created_at = now() - interval '400 days', revoked_at = now() - interval '60 days'
   WHERE dependent_player_id = test.pid(v_handoff);

  INSERT INTO account_handover (dependent_player_id, guardian_user_id, target_email, token_hash, sent_at, expires_at)
  VALUES (test.pid(v_claiming), v_guardian, 'cali@test.local', md5('cali') || md5('cali-2'), now(), now() + interval '2 days'),
    (test.pid(v_lapsed), v_guardian, 'lina@test.local', md5('lina') || md5('lina-2'), now() - interval '8 days', now() - interval '1 day');

  v_org := test.organization('MT18 ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'MT18 T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_t;

  -- ===== A1: the test ========================================================
  IF NOT minor_guardianship_aged_out('minor', pg_temp.dob_turning_18_in(0)) THEN
    RAISE EXCEPTION 'A1 FAIL: the 18th birthday itself must count';
  END IF;
  IF minor_guardianship_aged_out('minor', pg_temp.dob_turning_18_in(1)) THEN
    RAISE EXCEPTION 'A1 FAIL: the day before the 18th birthday must not count';
  END IF;
  IF minor_guardianship_aged_out('authorised', pg_temp.dob_turning_18_in(-100)) THEN
    RAISE EXCEPTION 'A1 FAIL: an adult basis never ages out';
  END IF;
  IF minor_guardianship_aged_out('minor', NULL) IS NOT FALSE THEN
    RAISE EXCEPTION 'A1 FAIL: no date of birth must be false, not NULL';
  END IF;
  RAISE NOTICE 'A1 PASS — a minor guardianship ages out on the 18th birthday';

  -- ===== A2: checkout ==========================================================
  v_err := pg_temp.error_of(format(
    $q$SELECT test.create_registration_with_payment(test.pid(%L), %L, 'standard', 4000, p_payer_user_id => %L)$q$,
    v_adult18, v_t, v_guardian));
  IF v_err NOT LIKE '42501%AGED_OUT%' THEN
    RAISE EXCEPTION 'A2 FAIL: registering an 18-year-old gave %', COALESCE(v_err, 'no error');
  END IF;
  IF EXISTS (SELECT 1 FROM registrations WHERE player_id = test.pid(v_adult18)) THEN
    RAISE EXCEPTION 'A2 FAIL: a refused registration was written';
  END IF;

  PERFORM test.create_registration_with_payment(test.pid(v_seventeen), v_t, 'standard', 4000, p_payer_user_id => v_guardian);

  INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status, cancelled_at, cancellation_reason)
    VALUES (test.pid(v_grace), v_t, 1, 'cancelled', now(), 'payment_failed')
    RETURNING id INTO v_reg;
  v_err := pg_temp.error_of(format(
    $q$SELECT test.start_new_payment_attempt(%L, 'standard', 4000, %L)$q$, v_reg, v_guardian));
  IF v_err NOT LIKE '42501%AGED_OUT%' THEN
    RAISE EXCEPTION 'A2 FAIL: a new payment attempt for an aged-out minor gave %', COALESCE(v_err, 'no error');
  END IF;
  IF EXISTS (SELECT 1 FROM payments WHERE registration_id = v_reg) THEN
    RAISE EXCEPTION 'A2 FAIL: a refused payment attempt was written';
  END IF;
  RAISE NOTICE 'A2 PASS — no new registration or payment for an aged-out minor; a 17-year-old still registers';

  -- ===== A3: consent ===========================================================
  v_err := pg_temp.error_of(format(
    $q$SELECT record_sensitive_data_consent(test.pid(%L), 'health', true, '2026-11-24', %L)$q$,
    v_adult18, v_guardian));
  IF v_err NOT LIKE '42501%AGED_OUT%' THEN
    RAISE EXCEPTION 'A3 FAIL: a guardian''s grant for an 18-year-old gave %', COALESCE(v_err, 'no error');
  END IF;

  INSERT INTO sensitive_data_consents (player_id, category, version, granted_by, on_behalf_basis)
    VALUES (test.pid(v_adult18), 'health', '2026-11-24', v_guardian, 'minor');
  IF NOT record_sensitive_data_consent(test.pid(v_adult18), 'health', false, NULL, v_guardian) THEN
    RAISE EXCEPTION 'A3 FAIL: the guardian''s withdrawal was not recorded';
  END IF;
  IF record_sensitive_data_consent(test.pid(v_seventeen), 'health', true, '2026-11-24', v_guardian) IS NOT TRUE THEN
    RAISE EXCEPTION 'A3 FAIL: a guardian''s grant for a 17-year-old was refused';
  END IF;
  RAISE NOTICE 'A3 PASS — an aged-out minor''s consent is their own; withdrawal still works';

  -- ===== E1: ending guardianships past the grace period =======================
  -- Runs before N1, as the scheduled job does, so a revoked guardianship gets
  -- no turned_18 notice.
  SELECT count(*) INTO v_count FROM end_aged_out_minor_guardianships(30);
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'E1 FAIL: expected 2 guardianships ended, got %', v_count;
  END IF;
  IF (SELECT status FROM guardianships WHERE id = g_over) <> 'revoked'
     OR (SELECT status FROM guardianships WHERE id = g_lapsed) <> 'revoked' THEN
    RAISE EXCEPTION 'E1 FAIL: a guardianship past its grace period is still active';
  END IF;
  IF (SELECT status FROM guardianships WHERE id = g_grace) <> 'active' THEN
    RAISE EXCEPTION 'E1 FAIL: a guardianship still in its grace period was ended';
  END IF;
  IF (SELECT status FROM guardianships WHERE id = g_claiming) <> 'active' THEN
    RAISE EXCEPTION 'E1 FAIL: a pending handover claim did not hold the guardianship';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM guardianship_age_out_notices WHERE guardianship_id = g_over AND stage = 'ended') THEN
    RAISE EXCEPTION 'E1 FAIL: no ended notice recorded';
  END IF;
  IF (SELECT count(*) FROM end_aged_out_minor_guardianships(30)) <> 0 THEN
    RAISE EXCEPTION 'E1 FAIL: a second run ended something again';
  END IF;
  v_err := pg_temp.error_of('SELECT * FROM end_aged_out_minor_guardianships(-1)');
  IF v_err NOT LIKE '22023%' THEN
    RAISE EXCEPTION 'E1 FAIL: a negative grace period gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'E1 PASS — the guardianship ends after the grace period unless a handover is pending';

  -- ===== N1: notices ===========================================================
  CREATE TEMP TABLE mt18_notices ON COMMIT DROP AS
    SELECT * FROM claim_guardianship_age_out_notices(30, 30);

  SELECT * INTO v_row FROM mt18_notices WHERE guardianship_id = g_soon;
  IF v_row.stage IS DISTINCT FROM 'upcoming'
     OR v_row.turns_18_on <> eighteenth_birthday(pg_temp.dob_turning_18_in(10))
     OR v_row.access_ends_on <> eighteenth_birthday(pg_temp.dob_turning_18_in(10)) + 30
     OR v_row.guardian_user_id <> v_guardian
     OR v_row.dependent_player_id <> test.pid(v_soon) THEN
    RAISE EXCEPTION 'N1 FAIL: upcoming notice: %', row_to_json(v_row);
  END IF;
  SELECT * INTO v_row FROM mt18_notices WHERE guardianship_id = g_grace;
  IF v_row.stage IS DISTINCT FROM 'turned_18' OR v_row.access_ends_on <> eighteenth_birthday(pg_temp.dob_turning_18_in(-10)) + 30 THEN
    RAISE EXCEPTION 'N1 FAIL: turned_18 notice: %', row_to_json(v_row);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM mt18_notices WHERE guardianship_id = g_adult18 AND stage = 'turned_18') THEN
    RAISE EXCEPTION 'N1 FAIL: a birthday today must send the turned_18 notice';
  END IF;
  IF EXISTS (SELECT 1 FROM mt18_notices WHERE dependent_player_id IN (v_far, v_helped, v_revoked, v_over, v_lapsed)) THEN
    RAISE EXCEPTION 'N1 FAIL: a notice went to someone outside the window, on another basis, revoked or ended';
  END IF;
  IF (SELECT count(*) FROM claim_guardianship_age_out_notices(30, 30)) <> 0 THEN
    RAISE EXCEPTION 'N1 FAIL: a second run sent the same notices again';
  END IF;
  v_err := pg_temp.error_of('SELECT * FROM claim_guardianship_age_out_notices(-1, 30)');
  IF v_err NOT LIKE '22023%' THEN
    RAISE EXCEPTION 'N1 FAIL: a negative notice window gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'N1 PASS — each notice goes out once, to active minor guardianships in the window';

  -- ===== R1: a failed email is sent again =====================================
  DELETE FROM guardianship_age_out_notices
    WHERE (guardianship_id = g_over AND stage = 'ended')
       OR (guardianship_id = g_grace AND stage = 'turned_18');
  SELECT count(*) INTO v_count FROM end_aged_out_minor_guardianships(30);
  SELECT * INTO v_row FROM end_aged_out_minor_guardianships(30);
  IF v_row IS NOT NULL THEN
    RAISE EXCEPTION 'R1 FAIL: a third run returned an ended notice again: %', row_to_json(v_row);
  END IF;
  IF v_count <> 1
     OR NOT EXISTS (SELECT 1 FROM guardianship_age_out_notices WHERE guardianship_id = g_over AND stage = 'ended') THEN
    RAISE EXCEPTION 'R1 FAIL: the released ended notice came back % times', v_count;
  END IF;
  SELECT * INTO v_row FROM claim_guardianship_age_out_notices(30, 30);
  IF v_row.guardianship_id IS DISTINCT FROM g_grace OR v_row.stage <> 'turned_18' THEN
    RAISE EXCEPTION 'R1 FAIL: the released turned_18 notice came back as %', row_to_json(v_row);
  END IF;
  IF EXISTS (SELECT 1 FROM guardianship_age_out_notices n
               JOIN guardianships g ON g.id = n.guardianship_id
              WHERE g.dependent_player_id = test.pid(v_handoff)) THEN
    RAISE EXCEPTION 'R1 FAIL: a guardianship revoked by hand got an age-out notice';
  END IF;
  RAISE NOTICE 'R1 PASS — a released notice is sent again, once';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
