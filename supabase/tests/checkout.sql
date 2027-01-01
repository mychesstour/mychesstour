-- =============================================================================
-- DB regression test for start_checkout's pricing (#1111):
--   P1  the price is the fee row's amount, less the early-bird discount before
--       early_bird_until, plus the late fee from late_from; the line, the
--       registration and the attempt carry the fee row and that price. A
--       price above the total the payer was shown is PRICE_CHANGED, with
--       nothing written; the same or a lower one goes through
--   P2  each tier's conditions, refused as FEE_NOT_ELIGIBLE:
--       titled_players  a title in titles, on a verified FIDE id
--       rating_based    the rating the tournament is rated on within
--                       min_rating..max_rating; unrated only with no
--                       min_rating
--       age_based       age by age_cutoff, max_age exclusive
--       nationality     the fee's country
--       oku             an approved OKU card, not a pending or rejected one
--       A player who qualifies for nothing else pays the standard fee.
--   P3  a fee that isn't the tournament's, an item without a fee, and a
--       participant listed twice are INVALID_CART, with nothing written
--   P4  a retry moves the registration to the new fee row and clears its
--       cancellation; the old attempt is failed (superseded)
--   P5  checkout_attempts CHECKs: a negative total, a bad currency, paid
--       without paid_at, a CHIP purchase used twice
--   S1  RLS: the payer reads their attempt, org staff with payment.read read
--       their tournament's, an outsider reads none, clients write nothing
-- Carts of several players, settlement, expiry and refunds are covered by
-- checkout_attempts.sql and checkout_holds.sql; the payer rules by
-- payer_acts_for.sql.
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

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline, age_cutoff,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    is_fide_rated, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days', 'january_1',
    'classical', 9, 'swiss', 90, 30, 100,
    true, 'published', 'ck-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.cart(p_player uuid, p_fee integer) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('player_id', p_player, 'entry_fee_id', p_fee));
$$;

CREATE FUNCTION pg_temp.checkout_sql(p_payer uuid, p_t uuid, p_items jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT format('SELECT start_checkout(%L, %L, %L::jsonb)', p_payer, p_t, p_items);
$$;

DO $$
DECLARE
  v_org           uuid := test.organization('CK ORG');
  v_owner         uuid;
  v_member_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_payer         uuid := gen_random_uuid();
  v_t             uuid;
  v_late          uuid;
  v_gm            uuid;
  v_rated         uuid;
  v_strong        uuid;
  v_unrated       uuid;
  v_teen          uuid;
  v_eighteen      uuid;
  v_ages_org      uuid;
  v_ages          uuid;
  v_earliest      date;
  v_cut           record;
  v_res           jsonb;
  v_reg           registrations;
  v_old_attempt   uuid;
  v_count         integer;
  v_detail        text;
BEGIN
  v_owner := test.account('ck-owner@test.local');
  PERFORM test.account('ck-member@test.local', 'M', 'C', v_member_auth);
  PERFORM test.account('ck-outsider@test.local', 'X', 'C', v_outsider_auth);
  PERFORM test.account('ck-payer@test.local', 'P', 'C', v_payer);
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_member_auth, id FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  v_t := pg_temp.tournament(v_org, 'CK OPEN');
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, early_bird_until, early_bird_discount_cents,
                                     titles, max_rating, min_rating, max_age)
  VALUES (v_t, 1, 'standard',       10000, now() + interval '1 day', 2000, NULL,              NULL, NULL, NULL),
         (v_t, 2, 'titled_players',     0, NULL,                     NULL, ARRAY['GM','IM']::chess_title[], NULL, NULL, NULL),
         (v_t, 3, 'rating_based',    6000, NULL,                     NULL, NULL,              1800, NULL, NULL),
         (v_t, 4, 'oku',             7000, NULL,                     NULL, NULL,              NULL, NULL, NULL),
         (v_t, 5, 'age_based',       4000, NULL,                     NULL, NULL,              NULL, NULL, 18),
         (v_t, 6, 'rating_based',    5000, NULL,                     NULL, NULL,              2400, 2000, NULL);

  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, nationality, late_from, late_fee_cents)
  VALUES (v_t, 7, 'nationality', 3000, 'MY', now() - interval '1 hour', 1000);

  v_late := pg_temp.tournament(v_org, 'CK LATE');
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, late_from, late_fee_cents)
  VALUES (v_late, 1, 'standard', 10000, now() - interval '1 hour', 1500);

  -- The participants: the payer acts for all of them as a guardian.
  INSERT INTO fide_players (id, name, title) VALUES (9100001, 'Grandmaster, Gail', 'GM'), (9100002, 'Rated, Ray', NULL), (9100003, 'Strong, Sam', NULL);
  INSERT INTO fide_ratings (id, month, standard, rapid, blitz)
  VALUES (9100001, date_trunc('month', current_date)::date, 2500, 2500, 2500),
         (9100002, date_trunc('month', current_date)::date, 1700, 1900, 1900),
         (9100003, date_trunc('month', current_date)::date, 2100, 2100, 2100);
  v_gm := test.dependent('Gail', 'CK', DATE '1990-01-01');
  v_rated := test.dependent('Ray', 'CK', DATE '1990-01-01');
  v_strong := test.dependent('Sam', 'CK', DATE '1990-01-01');
  v_unrated := test.dependent('Una', 'CK', DATE '1990-01-01');
  v_teen := test.dependent('Tia', 'CK', (current_date - interval '16 years')::date);
  -- Turned 18 the day before 1 January of the tournament's year.
  v_eighteen := test.dependent('Eli', 'CK',
    make_date(extract(year FROM current_date + 30)::integer - 19, 12, 31));
  UPDATE players SET fide_id = 9100001, fide_rating_verified = true WHERE id = v_gm;
  UPDATE players SET fide_id = 9100002, fide_rating_verified = true WHERE id = v_rated;
  UPDATE players SET fide_id = 9100003, fide_rating_verified = true WHERE id = v_strong;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method)
  SELECT v_payer, p, 'carer', 'authorised', 'player_invite'
  FROM unnest(ARRAY[v_gm, v_rated, v_strong, v_unrated, v_eighteen]) p;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method)
  VALUES (v_payer, v_teen, 'parent', 'minor', NULL);

  -- ===== P1: the price ======================================================
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_rated, 1));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 8000
     OR (v_res -> 'items' -> 0 ->> 'entry_fee_id')::integer <> 1
     OR (v_res ->> 'total_gross_cents')::integer <> 8000 THEN
    RAISE EXCEPTION 'P1 FAIL: the early-bird price should be 10000 - 2000, got %', v_res;
  END IF;
  SELECT * INTO v_reg FROM registrations WHERE id = (v_res -> 'items' -> 0 ->> 'registration_id')::uuid;
  IF v_reg.entry_fee_id <> 1 OR v_reg.status <> 'pending_payment'
     OR (SELECT entry_fee_id FROM payments WHERE id = v_reg.current_payment_id) <> 1
     OR (SELECT total_gross_cents FROM checkout_attempts WHERE id = (v_res ->> 'checkout_attempt_id')::uuid) <> 8000 THEN
    RAISE EXCEPTION 'P1 FAIL: the registration, line and attempt should carry fee 1 at 8000';
  END IF;

  v_res := start_checkout(v_payer, v_late, pg_temp.cart(v_rated, 1));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 11500 THEN
    RAISE EXCEPTION 'P1 FAIL: the late price should be 10000 + 1500, got %', v_res;
  END IF;
  SELECT * INTO v_reg FROM registrations WHERE tournament_id = v_late AND player_id = v_rated;
  SELECT count(*) INTO v_count FROM checkout_attempts;
  BEGIN
    PERFORM start_checkout(v_payer, v_late, pg_temp.cart(v_rated, 1), 10000);
    RAISE EXCEPTION 'P1 FAIL: charged 11500 to a payer who was shown 10000';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    IF SQLERRM NOT LIKE 'PRICE_CHANGED%' THEN RAISE; END IF;
    IF v_detail <> '11500' THEN
      RAISE EXCEPTION 'P1 FAIL: the detail should be the new total, got %', v_detail;
    END IF;
  END;
  IF (SELECT count(*) FROM checkout_attempts) <> v_count
     OR (SELECT r.current_payment_id FROM registrations r WHERE r.id = v_reg.id) <> v_reg.current_payment_id
     OR (SELECT a.status FROM checkout_attempts a JOIN payments p ON p.checkout_attempt_id = a.id
         WHERE p.id = v_reg.current_payment_id) <> 'pending' THEN
    RAISE EXCEPTION 'P1 FAIL: a changed price should write nothing and leave the open attempt alone';
  END IF;
  PERFORM start_checkout(v_payer, v_late, pg_temp.cart(v_rated, 1), 11500);
  v_res := start_checkout(v_payer, v_late, pg_temp.cart(v_rated, 1), 12000);
  IF (v_res ->> 'total_gross_cents')::integer <> 11500 THEN
    RAISE EXCEPTION 'P1 FAIL: a lower price than shown should be charged as it is, got %', v_res;
  END IF;
  RAISE NOTICE 'P1 PASS — early-bird and late prices, carried by the line, registration and attempt';

  -- ===== P2: each tier's conditions ========================================
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_gm, 2));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 0 THEN
    RAISE EXCEPTION 'P2 FAIL: a GM should get the free titled fee';
  END IF;
  UPDATE players SET fide_rating_verified = false WHERE id IN (v_gm, v_strong);
  PERFORM pg_temp.expect_error('P2 titled, FIDE id not verified',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_gm, 2))), 'P0001 FEE_NOT_ELIGIBLE%');
  PERFORM pg_temp.expect_error('P2 rating range, FIDE id not verified',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_strong, 6))), 'P0001 FEE_NOT_ELIGIBLE%');
  UPDATE players SET fide_rating_verified = true WHERE id IN (v_gm, v_strong);
  PERFORM pg_temp.expect_error('P2 titled without a title',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_unrated, 2))), 'P0001%FEE_NOT_ELIGIBLE%');

  PERFORM pg_temp.expect_error('P2 rating above max',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_strong, 3))), 'P0001%FEE_NOT_ELIGIBLE%');
  PERFORM pg_temp.expect_error('P2 rating below min',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_rated, 6))), 'P0001%FEE_NOT_ELIGIBLE%');
  PERFORM pg_temp.expect_error('P2 unrated with a min rating',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_unrated, 6))), 'P0001%FEE_NOT_ELIGIBLE%');
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_strong, 6));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 5000 THEN
    RAISE EXCEPTION 'P2 FAIL: a 2100 should get the 2000..2400 fee';
  END IF;

  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_unrated, 1));
  IF (v_res -> 'items' -> 0 ->> 'entry_fee_id')::integer <> 1 THEN
    RAISE EXCEPTION 'P2 FAIL: an unrated player should pay the standard fee';
  END IF;

  UPDATE players SET nationality = 'SG' WHERE id = v_unrated;
  PERFORM pg_temp.expect_error('P2 nationality fee for another country',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_unrated, 7))), 'P0001%FEE_NOT_ELIGIBLE%');
  UPDATE players SET nationality = 'MY' WHERE id = v_unrated;
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_unrated, 7));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 4000 THEN
    RAISE EXCEPTION 'P2 FAIL: a Malaysian should pay the MY fee with its own late fee, 3000 + 1000, got %', v_res;
  END IF;

  PERFORM pg_temp.expect_error('P2 OKU fee without a card',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_unrated, 4))), 'P0001%FEE_NOT_ELIGIBLE%');
  INSERT INTO oku_verifications (player_id, status, document_path, submitted_at)
  VALUES (v_unrated, 'pending', 'players/' || v_unrated || '/oku/card.jpg', now());
  PERFORM pg_temp.expect_error('P2 OKU fee with a pending card',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_unrated, 4))), 'P0001%FEE_NOT_ELIGIBLE%');
  UPDATE oku_verifications SET status = 'rejected', reviewed_at = now(), review_note = 'Blurry' WHERE player_id = v_unrated;
  PERFORM pg_temp.expect_error('P2 OKU fee with a rejected card',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_unrated, 4))), 'P0001%FEE_NOT_ELIGIBLE%');
  UPDATE oku_verifications SET status = 'approved', review_note = NULL WHERE player_id = v_unrated;
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_unrated, 4));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 7000 THEN
    RAISE EXCEPTION 'P2 FAIL: a player with an approved OKU card should get the OKU fee';
  END IF;

  PERFORM pg_temp.expect_error('P2 18 on the cutoff',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_t, pg_temp.cart(v_eighteen, 5))), 'P0001%FEE_NOT_ELIGIBLE%');
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_teen, 5));
  IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 4000 THEN
    RAISE EXCEPTION 'P2 FAIL: a 16-year-old should get the under-18 fee';
  END IF;

  -- The three cutoffs for an under-12 rule: the earliest birth date that
  -- qualifies, and the day before it.
  -- An organization of its own, so S1 can count v_org's attempts.
  v_ages_org := test.organization('CK AGES ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_ages_org, 'standard');
  FOR v_cut IN
    SELECT * FROM (VALUES
      ('january_1'::age_cutoff, DATE '2026-07-15', DATE '2014-01-01'),
      ('birthday',              DATE '2026-07-15', DATE '2014-07-16'),
      ('december_31',           DATE '2026-07-15', DATE '2015-01-01'),
      -- Starting on 1 January, the choice still tells the two apart.
      ('january_1',             DATE '2027-01-01', DATE '2015-01-01'),
      ('birthday',              DATE '2027-01-01', DATE '2015-01-02')) AS c(cutoff, starts, earliest)
  LOOP
    IF NOT meets_age_rule(v_cut.earliest, v_cut.cutoff, v_cut.starts, NULL, 12::smallint)
       OR meets_age_rule(v_cut.earliest - 1, v_cut.cutoff, v_cut.starts, NULL, 12::smallint) THEN
      RAISE EXCEPTION 'P2 FAIL: on % for %, % should be the first birth date admitted', v_cut.cutoff, v_cut.starts, v_cut.earliest;
    END IF;
  END LOOP;

  -- And through checkout, from the start date the tournament has.
  FOR v_cut IN SELECT unnest(enum_range(NULL::age_cutoff)) AS cutoff
  LOOP
    v_ages := pg_temp.tournament(v_ages_org, 'CK AGES ' || v_cut.cutoff);
    UPDATE tournaments SET age_cutoff = v_cut.cutoff WHERE id = v_ages;
    SELECT CASE v_cut.cutoff
             WHEN 'january_1' THEN make_date(date_part('year', start_date)::integer - 12, 1, 1)
             WHEN 'birthday' THEN (start_date - interval '12 years')::date + 1
             ELSE make_date(date_part('year', start_date)::integer - 11, 1, 1)
           END
    INTO v_earliest FROM tournaments WHERE id = v_ages;
    INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, max_age)
    VALUES (v_ages, 1, 'age_based', 2000, 12);
    UPDATE player_details SET date_of_birth = v_earliest - 1 WHERE player_id = v_teen;
    PERFORM pg_temp.expect_error('P2 a day too old on ' || v_cut.cutoff,
      pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_ages, pg_temp.cart(v_teen, 1))), 'P0001%FEE_NOT_ELIGIBLE%');
    UPDATE player_details SET date_of_birth = v_earliest WHERE player_id = v_teen;
    v_res := start_checkout(v_payer, v_ages, pg_temp.cart(v_teen, 1));
    IF (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 2000 THEN
      RAISE EXCEPTION 'P2 FAIL: born % should be under 12 on %', v_earliest, v_cut.cutoff;
    END IF;
  END LOOP;
  UPDATE player_details SET date_of_birth = (current_date - interval '16 years')::date WHERE player_id = v_teen;
  RAISE NOTICE 'P2 PASS — titled, rating range, nationality, OKU and age conditions, on each cutoff';

  -- ===== P3: invalid carts =================================================
  SELECT count(*) INTO v_count FROM checkout_attempts;
  PERFORM pg_temp.expect_error('P3 another tournament''s fee',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_late, pg_temp.cart(v_unrated, 4))), 'P0001%INVALID_CART%not an entry fee%');
  PERFORM pg_temp.expect_error('P3 no fee',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_late, jsonb_build_array(jsonb_build_object('player_id', v_unrated)))),
    'P0001%INVALID_CART%entry_fee_id%');
  PERFORM pg_temp.expect_error('P3 listed twice',
    pg_temp.error_of(pg_temp.checkout_sql(v_payer, v_late, pg_temp.cart(v_unrated, 1) || pg_temp.cart(v_unrated, 1))),
    'P0001%INVALID_CART%twice%');
  IF (SELECT count(*) FROM checkout_attempts) <> v_count THEN
    RAISE EXCEPTION 'P3 FAIL: a refused cart should write nothing';
  END IF;
  RAISE NOTICE 'P3 PASS — a foreign fee, a missing fee and a repeated player are refused, nothing written';

  -- ===== P4: a retry moves the fee =========================================
  SELECT * INTO v_reg FROM registrations WHERE tournament_id = v_t AND player_id = v_rated;
  SELECT checkout_attempt_id INTO v_old_attempt FROM payments WHERE id = v_reg.current_payment_id;
  UPDATE registrations SET status = 'cancelled', cancelled_at = now(), cancellation_reason = 'payment_expired'
  WHERE id = v_reg.id;
  v_res := start_checkout(v_payer, v_t, pg_temp.cart(v_rated, 3));
  SELECT * INTO v_reg FROM registrations WHERE id = v_reg.id;
  IF v_reg.entry_fee_id <> 3 OR v_reg.status <> 'pending_payment'
     OR v_reg.cancelled_at IS NOT NULL OR v_reg.cancellation_reason IS NOT NULL
     OR (v_res -> 'items' -> 0 ->> 'gross_amount_cents')::integer <> 6000
     OR (SELECT status FROM checkout_attempts WHERE id = v_old_attempt) <> 'failed' THEN
    RAISE EXCEPTION 'P4 FAIL: a retry should move the registration to fee 3, revive it and fail the old attempt';
  END IF;
  RAISE NOTICE 'P4 PASS — a retry moves the fee, clears the cancellation, supersedes the old attempt';

  -- ===== P5: the CHECKs ====================================================
  PERFORM pg_temp.expect_error('P5 negative total',
    pg_temp.error_of(format('INSERT INTO checkout_attempts (tournament_id, total_gross_cents, due_at) VALUES (%L, -1, now())', v_t)),
    '23514%chk_checkout_attempts_total_gross_cents%');
  PERFORM pg_temp.expect_error('P5 currency',
    pg_temp.error_of(format('INSERT INTO checkout_attempts (tournament_id, total_gross_cents, due_at, currency) VALUES (%L, 0, now(), ''myr'')', v_t)),
    '23514%chk_checkout_attempts_currency%');
  PERFORM pg_temp.expect_error('P5 paid without paid_at',
    pg_temp.error_of(format('INSERT INTO checkout_attempts (tournament_id, total_gross_cents, due_at, status) VALUES (%L, 0, now(), ''paid'')', v_t)),
    '23514%chk_checkout_attempts_paid_at%');
  INSERT INTO checkout_attempts (tournament_id, total_gross_cents, due_at, gateway_transaction_id) VALUES (v_t, 0, now(), 'CK-PURCHASE');
  PERFORM pg_temp.expect_error('P5 purchase twice',
    pg_temp.error_of(format('INSERT INTO checkout_attempts (tournament_id, total_gross_cents, due_at, gateway_transaction_id) VALUES (%L, 0, now(), ''CK-PURCHASE'')', v_t)),
    '23505%uq_checkout_attempts_gateway_transaction%');
  RAISE NOTICE 'P5 PASS — total, currency, paid_at and one attempt per CHIP purchase';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_payer, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM checkout_attempts WHERE payer_user_id = v_payer)
     OR EXISTS (SELECT 1 FROM checkout_attempts WHERE payer_user_id IS DISTINCT FROM v_payer) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a payer should read exactly their own attempts';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM checkout_attempts WHERE tournament_id IN (v_t, v_late))
     <> (SELECT count(*) FROM checkout_attempts) OR NOT EXISTS (SELECT 1 FROM checkout_attempts) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: org staff should read their tournaments'' attempts';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM checkout_attempts) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider should read no attempts';
  END IF;
  PERFORM pg_temp.expect_error('S1 client insert',
    pg_temp.error_of(format('INSERT INTO checkout_attempts (tournament_id, total_gross_cents, due_at) VALUES (%L, 0, now())', v_t)),
    '42501%');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — payers and org staff read theirs, outsiders none, clients write nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
