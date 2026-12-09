-- =============================================================================
-- Regression test for each user's language (#899).
--
-- Covers:
--   L1  a signup with locale 'ms' in its metadata stores ms
--   L2  a signup with no locale, an unknown one, or a non-text one stores en,
--       and is not refused
--   L3  a users row inserted without a locale gets en; a value outside the
--       enum is refused with 22P02; en and ms can be written
--   L4  an account claim with a locale sets it on the dependent's existing
--       row; a claim without one keeps the row's locale
--   L5  a signed-in client can't change its own locale directly (the API
--       writes it with the service role)
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs. A failing assertion
-- RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.signup(p_email text, p_meta jsonb) RETURNS app_locale
LANGUAGE plpgsql AS $fn$
DECLARE
  v_auth   uuid := gen_random_uuid();
  v_locale app_locale;
BEGIN
  INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES (v_auth, p_email,
            jsonb_build_object('first_name', 'Lee', 'last_name', 'Locale') || p_meta);
  SELECT locale INTO v_locale FROM users WHERE auth_user_id = v_auth;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'signup % left no users row', p_email;
  END IF;
  RETURN v_locale;
END;
$fn$;

DO $$
DECLARE
  v_adult_dob date := ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '25 years')::date;
  v_guardian  uuid;
  v_dep_ms    uuid;
  v_dep_keep  uuid;
  v_user      uuid;
  v_locale    app_locale;
  v_refused   boolean;
BEGIN
  -- ---- L1 ------------------------------------------------------------------
  v_locale := pg_temp.signup('locale-l1@test.local', '{"locale":"ms"}');
  IF v_locale IS DISTINCT FROM 'ms' THEN
    RAISE EXCEPTION 'L1 FAIL: a signup in ms stored %', v_locale;
  END IF;
  RAISE NOTICE 'L1 PASS — a signup in ms stores ms';

  -- ---- L2 ------------------------------------------------------------------
  IF pg_temp.signup('locale-l2a@test.local', '{}') IS DISTINCT FROM 'en' THEN
    RAISE EXCEPTION 'L2 FAIL: a signup with no locale did not store en';
  END IF;
  IF pg_temp.signup('locale-l2b@test.local', '{"locale":"fr"}') IS DISTINCT FROM 'en' THEN
    RAISE EXCEPTION 'L2 FAIL: an unknown locale did not fall back to en';
  END IF;
  IF pg_temp.signup('locale-l2c@test.local', '{"locale":7}') IS DISTINCT FROM 'en' THEN
    RAISE EXCEPTION 'L2 FAIL: a non-text locale did not fall back to en';
  END IF;
  IF pg_temp.signup('locale-l2d@test.local', '{"locale":"MS"}') IS DISTINCT FROM 'en' THEN
    RAISE EXCEPTION 'L2 FAIL: an upper-case locale was not treated as unknown';
  END IF;
  RAISE NOTICE 'L2 PASS — a missing or unknown locale stores en without refusing';

  -- ---- L3 ------------------------------------------------------------------
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'locale-l3@test.local', 'Dee', 'Default')
    RETURNING id, locale INTO v_user, v_locale;
  IF v_locale IS DISTINCT FROM 'en' THEN
    RAISE EXCEPTION 'L3 FAIL: the column default is %', v_locale;
  END IF;
  UPDATE users SET locale = 'ms' WHERE id = v_user;
  IF (SELECT locale FROM users WHERE id = v_user) IS DISTINCT FROM 'ms' THEN
    RAISE EXCEPTION 'L3 FAIL: ms could not be written';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE users SET locale = 'fr' WHERE id = v_user;
  EXCEPTION WHEN invalid_text_representation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'L3 FAIL: a locale outside the enum was stored';
  END IF;
  RAISE NOTICE 'L3 PASS — defaults to en, only en and ms are accepted';

  -- ---- L4 ------------------------------------------------------------------
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (gen_random_uuid(), 'locale-guardian@test.local', 'Gwen', 'Guardian')
    RETURNING id INTO v_guardian;
  INSERT INTO player_profiles (user_id) VALUES (v_guardian);
  v_dep_ms := (create_dependent(v_guardian, 'Mia', 'Malay', v_adult_dob, 'carer',
                                'authorised', '2026-11-24')->>'dependent_id')::uuid;
  v_dep_keep := (create_dependent(v_guardian, 'Ken', 'Keep', v_adult_dob, 'carer',
                                  'authorised', '2026-11-24')->>'dependent_id')::uuid;
  UPDATE users SET locale = 'ms' WHERE id = v_dep_keep;
  PERFORM create_account_claim(v_guardian, v_dep_ms, 'locale-mia@test.local', repeat('e', 64));
  PERFORM create_account_claim(v_guardian, v_dep_keep, 'locale-ken@test.local', repeat('f', 64));

  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    VALUES (gen_random_uuid(), 'locale-mia@test.local', now(),
            jsonb_build_object('claim_token_hash', repeat('e', 64),
                               'terms_version', '2026-11-24', 'locale', 'ms'));
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    VALUES (gen_random_uuid(), 'locale-ken@test.local', now(),
            jsonb_build_object('claim_token_hash', repeat('f', 64),
                               'terms_version', '2026-11-24'));

  IF (SELECT locale FROM users WHERE id = v_dep_ms) IS DISTINCT FROM 'ms' THEN
    RAISE EXCEPTION 'L4 FAIL: a claim in ms did not set the claimed row to ms';
  END IF;
  IF (SELECT locale FROM users WHERE id = v_dep_keep) IS DISTINCT FROM 'ms' THEN
    RAISE EXCEPTION 'L4 FAIL: a claim with no locale changed the row''s locale';
  END IF;
  IF (SELECT count(*) FROM users WHERE id IN (v_dep_ms, v_dep_keep)
        AND auth_user_id IS NOT NULL AND account_type = 'self') <> 2 THEN
    RAISE EXCEPTION 'L4 FAIL: the claims did not link both rows';
  END IF;
  RAISE NOTICE 'L4 PASS — a claim sets the locale only when it sends one';

  -- ---- L5 ------------------------------------------------------------------
  IF has_column_privilege('authenticated', 'public.users', 'locale', 'UPDATE') THEN
    RAISE EXCEPTION 'L5 FAIL: authenticated may update users.locale directly';
  END IF;
  RAISE NOTICE 'L5 PASS — clients cannot write their own locale';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
