-- =============================================================================
-- DB regression test for assert_payer_acts_for and
-- assert_participant_not_self_managed_minor (#1111):
--   A1  a payer may pay for their own player
--   A2  a payer may pay for a dependent with an active guardianship, minor or
--       authorised
--   A3  NOT_GUARDIAN (42501) for a stranger's player, and for a dependent whose
--       guardianship was revoked
--   A4  AGED_OUT (42501) once a minor-basis dependent has turned 18; an
--       authorised-basis guardianship doesn't age out
--   A5  UNDER_18 for an account holder under 18 paying for themselves; a
--       dependent under 18 without an account is fine
--   A6  start_checkout runs both checks for every participant and writes
--       nothing when one fails
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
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

CREATE FUNCTION pg_temp.expect_error(p_label text, p_err text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(p_err, 'no error');
  END IF;
END $$;

CREATE FUNCTION pg_temp.acts_for_sql(p_payer uuid, p_player uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT format('SELECT assert_payer_acts_for(%L, %L)', p_payer, p_player);
$$;

DO $$
DECLARE
  v_org      uuid := test.organization('PA ORG');
  v_payer    uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_minor    uuid;
  v_carer    uuid;
  v_revoked  uuid;
  v_aged     uuid;
  v_adult_ok uuid;
  v_teen     uuid := gen_random_uuid();
  v_t        uuid;
  v_count    integer;
BEGIN
  PERFORM test.account('pa-payer@test.local', 'P', 'A', v_payer);
  PERFORM test.account('pa-stranger@test.local', 'S', 'A', v_stranger);
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  v_minor := test.dependent('Mia', 'PA', (current_date - interval '10 years')::date);
  v_carer := test.dependent('Cal', 'PA', DATE '1980-01-01');
  v_revoked := test.dependent('Rev', 'PA', (current_date - interval '10 years')::date);
  v_aged := test.dependent('Ada', 'PA', (current_date - interval '18 years')::date);
  v_adult_ok := test.dependent('Abe', 'PA', (current_date - interval '18 years')::date);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method)
  VALUES (v_payer, v_minor,    'parent', 'minor',      NULL),
         (v_payer, v_carer,    'carer',  'authorised', 'player_invite'),
         (v_payer, v_revoked,  'parent', 'minor',      NULL),
         (v_payer, v_aged,     'parent', 'minor',      NULL),
         (v_payer, v_adult_ok, 'carer',  'authorised', 'guardian_attestation');
  UPDATE guardianships SET status = 'revoked', revoked_at = now() WHERE dependent_player_id = v_revoked;

  -- ===== A1 / A2: who the payer may pay for ================================
  PERFORM assert_payer_acts_for(v_payer, test.player_of(v_payer));
  PERFORM assert_payer_acts_for(v_payer, v_minor);
  PERFORM assert_payer_acts_for(v_payer, v_carer);
  RAISE NOTICE 'A1 PASS — a payer pays for their own player';
  RAISE NOTICE 'A2 PASS — and for a dependent with an active guardianship, minor or authorised';

  -- ===== A3: NOT_GUARDIAN ==================================================
  PERFORM pg_temp.expect_error('A3 stranger',
    pg_temp.error_of(pg_temp.acts_for_sql(v_payer, test.player_of(v_stranger))), '42501%NOT_GUARDIAN%');
  PERFORM pg_temp.expect_error('A3 revoked',
    pg_temp.error_of(pg_temp.acts_for_sql(v_payer, v_revoked)), '42501%NOT_GUARDIAN%');
  RAISE NOTICE 'A3 PASS — a stranger''s player and a revoked dependent are NOT_GUARDIAN';

  -- ===== A4: AGED_OUT ======================================================
  PERFORM pg_temp.expect_error('A4 minor turned 18',
    pg_temp.error_of(pg_temp.acts_for_sql(v_payer, v_aged)), '42501%AGED_OUT%');
  PERFORM assert_payer_acts_for(v_payer, v_adult_ok);
  RAISE NOTICE 'A4 PASS — a minor-basis dependent ages out at 18; an authorised one doesn''t';

  -- ===== A5: UNDER_18 ======================================================
  PERFORM test.account('pa-teen@test.local', 'T', 'A', v_teen);
  UPDATE player_details SET date_of_birth = (current_date - interval '16 years')::date
  WHERE player_id = test.player_of(v_teen);
  PERFORM pg_temp.expect_error('A5 self-managed under 18',
    pg_temp.error_of(format('SELECT assert_participant_not_self_managed_minor(%L)', test.player_of(v_teen))),
    'P0001%UNDER_18%');
  PERFORM assert_participant_not_self_managed_minor(v_minor);
  RAISE NOTICE 'A5 PASS — an under-18 account holder is refused; an under-18 dependent is fine';

  -- ===== A6: start_checkout runs them for every participant ================
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'PA OPEN', 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'pa-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', 5000);

  SELECT count(*) INTO v_count FROM registrations;
  PERFORM pg_temp.expect_error('A6 one participant not the payer''s',
    pg_temp.error_of(format('SELECT start_checkout(%L, %L, %L::jsonb)', v_payer, v_t,
      jsonb_build_array(
        jsonb_build_object('player_id', v_minor, 'entry_fee_id', 1),
        jsonb_build_object('player_id', test.player_of(v_stranger), 'entry_fee_id', 1)))),
    '42501%NOT_GUARDIAN%');
  IF (SELECT count(*) FROM registrations) <> v_count THEN
    RAISE EXCEPTION 'A6 FAIL: a refused cart should write nothing';
  END IF;
  RAISE NOTICE 'A6 PASS — start_checkout checks every participant and writes nothing when one fails';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
