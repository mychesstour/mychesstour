-- =============================================================================
-- Registering needs a complete profile (#1199): date of birth, gender,
-- nationality and an identity document, for every player in the checkout.
-- (A date of birth is NOT NULL, so no player can lack one.)
--
-- Covers:
--   C1  start_checkout refuses a player with any one of them missing
--       (PROFILE_INCOMPLETE), for a paid and a free tournament, naming the
--       player and the detail, with DETAIL for the checkout route
--   C2  every missing detail is listed at once
--   C3  a cart with one complete and one incomplete player is refused, names
--       the incomplete one, and writes nothing
--   C4  the check is on the player: a guardian with a complete profile can't
--       register an incomplete dependent, and a guardian with an incomplete
--       one can register a complete dependent
--   C5  someone who can't act for the player is told that, not what is missing
--
-- Runs inside a transaction that ROLLBACKs. On success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_amount integer) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'rp-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
  VALUES (v_t, 1, 'standard', p_amount);
  RETURN v_t;
END $$;

-- NULL when the checkout went through (and is then undone), or the refusal's
-- message, a |, and its DETAIL.
CREATE FUNCTION pg_temp.refusal(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_detail text;
BEGIN
  PERFORM start_checkout(p_payer, p_t, (
    SELECT jsonb_agg(jsonb_build_object('player_id', x, 'entry_fee_id', 1)) FROM unnest(p_players) x
  ));
  RAISE EXCEPTION 'went through' USING ERRCODE = 'ZZ001';
EXCEPTION
  WHEN SQLSTATE 'ZZ001' THEN
    RETURN NULL;
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    RETURN SQLERRM || '|' || v_detail;
END $$;

DO $$
DECLARE
  v_org     uuid := test.organization('RP ORG');
  v_paid    uuid;
  v_free    uuid;
  v_t       uuid;
  v_payer   uuid;
  v_self    uuid;
  v_other   uuid;
  v_kai     uuid;
  v_lia     uuid;
  v_case    record;
  v_got     text;
  v_want    text;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_paid := pg_temp.tournament(v_org, 'RP PAID', 5000);
  v_free := pg_temp.tournament(v_org, 'RP FREE', 0);

  v_payer := test.account('rp-payer@test.local', 'Pat', 'Payer');
  v_other := test.account('rp-other@test.local', 'Otto', 'Other');
  v_self  := test.player_of(v_payer);
  v_kai   := test.dependent('Kai', 'Kid');
  v_lia   := test.dependent('Lia', 'Kid');
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
  VALUES (v_payer, v_kai, 'parent', 'minor'), (v_payer, v_lia, 'parent', 'minor');

  -- ===== C1 ===============================================================
  FOREACH v_t IN ARRAY ARRAY[v_paid, v_free] LOOP
    IF pg_temp.refusal(v_payer, v_t, v_self) IS NOT NULL THEN
      RAISE EXCEPTION 'C1 FAIL: a complete player was refused: %', pg_temp.refusal(v_payer, v_t, v_self);
    END IF;

    FOR v_case IN
      SELECT * FROM (VALUES
        ('gender',            'UPDATE players SET gender = NULL WHERE id = $1'),
        ('nationality',       'UPDATE players SET nationality = NULL WHERE id = $1'),
        ('identity_document', 'UPDATE player_details SET id_type = NULL, id_hash = NULL, id_last4 = NULL WHERE player_id = $1')
      ) AS c(detail, clear)
    LOOP
      EXECUTE v_case.clear USING v_self;
      v_got  := pg_temp.refusal(v_payer, v_t, v_self);
      v_want := 'PROFILE_INCOMPLETE: Pat Payer is missing ' || v_case.detail || '|'
        || jsonb_build_object('player_id', v_self, 'missing', ARRAY[v_case.detail])::text;
      IF v_got IS DISTINCT FROM v_want THEN
        RAISE EXCEPTION 'C1 FAIL: without % got %', v_case.detail, v_got;
      END IF;
      PERFORM test.complete_profile(v_self);
    END LOOP;
  END LOOP;
  RAISE NOTICE 'C1 PASS: any one missing detail is refused, paid or free';

  -- ===== C2 ===============================================================
  UPDATE players SET gender = NULL, nationality = NULL WHERE id = v_self;
  v_got := pg_temp.refusal(v_payer, v_paid, v_self);
  IF v_got IS NULL OR v_got NOT LIKE '%is missing gender, nationality|%' THEN
    RAISE EXCEPTION 'C2 FAIL: got %', v_got;
  END IF;
  RAISE NOTICE 'C2 PASS: every missing detail is listed';

  -- ===== C4 (a complete dependent of an incomplete guardian) ==============
  v_got := pg_temp.refusal(v_payer, v_paid, v_kai);
  IF v_got IS NOT NULL THEN
    RAISE EXCEPTION 'C4 FAIL: the guardian''s own profile was checked: %', v_got;
  END IF;
  PERFORM test.complete_profile(v_self);

  -- ===== C3, C4 ===========================================================
  UPDATE players SET nationality = NULL WHERE id = v_lia;
  v_got := pg_temp.refusal(v_payer, v_paid, v_self, v_kai, v_lia);
  IF v_got IS NULL OR v_got NOT LIKE 'PROFILE_INCOMPLETE: Lia Kid is missing nationality|%' THEN
    RAISE EXCEPTION 'C3 FAIL: got %', v_got;
  END IF;
  IF EXISTS (SELECT 1 FROM checkout_attempts WHERE tournament_id = v_paid)
     OR EXISTS (SELECT 1 FROM registrations WHERE tournament_id = v_paid) THEN
    RAISE EXCEPTION 'C3 FAIL: the refused checkout left rows behind';
  END IF;
  RAISE NOTICE 'C3 PASS: one incomplete player refuses the cart, by name';
  RAISE NOTICE 'C4 PASS: the player''s profile counts, not the guardian''s';

  -- ===== C5 ===============================================================
  v_got := pg_temp.refusal(v_other, v_paid, v_lia);
  IF v_got IS NULL OR v_got NOT LIKE 'NOT_GUARDIAN%' THEN
    RAISE EXCEPTION 'C5 FAIL: got %', v_got;
  END IF;
  RAISE NOTICE 'C5 PASS: a stranger learns nothing about the profile';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
