-- =============================================================================
-- DB regression test for tournament_entry_fees (#1104): a tournament's fees,
-- one row per fee, written only by replace_tournament_entry_fees.
--
-- Covers:
--   E1  replace_tournament_entry_fees saves the whole set, numbered 1, 2, 3, …
--       in the order given, and a second call replaces it
--   E2  a paid fee is at least RM5; a free fee is allowed
--   E3  each condition belongs to its tier (titles, rating band, age band,
--       a two-letter nationality), bands are ordered, and only one standard
--       and one OKU fee
--   E4  the early bird leaves at least RM5, a free fee has no early bird or
--       late fee, and the early bird ends before the late fee starts
--   E5  a tournament can't leave draft without a standard fee
--   E6  an age_based fee needs the tournament's age cutoff
--   E7  the fees freeze once the tournament has a registration
--   E8  the caller needs tournament.update; a missing tournament and a
--       non-array are refused
--   E9  RLS: anyone reads a published tournament's fees, nobody else's draft
--   E10 update_tournament saves columns and fees together, or either alone
--   E11 fees it can't save undo the columns too
--   E12 it needs tournament.update and takes only the columns an edit can change
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it
-- persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.expect_error(p_sql text, p_like text, p_label text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_like THEN
      RAISE EXCEPTION '% FAIL: expected an error like "%", got: %', p_label, p_like, SQLERRM;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION '% FAIL: expected an error like "%", but the statement succeeded', p_label, p_like;
END;
$$;

CREATE FUNCTION pg_temp.new_tournament(p_org uuid, p_name text)
RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.publish(p_t uuid)
RETURNS void
LANGUAGE sql AS $$
  UPDATE tournaments
  SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
      registration_closed_at = registration_deadline
  WHERE id = p_t;
$$;

-- replace_tournament_entry_fees as a statement for expect_error: p_fees is the
-- JSON text of the fee array.
CREATE FUNCTION pg_temp.replace_sql(p_t uuid, p_user uuid, p_fees text)
RETURNS text
LANGUAGE sql AS $$
  SELECT format('SELECT replace_tournament_entry_fees(%L, %L, %L::jsonb)', p_t, p_user, p_fees);
$$;

CREATE FUNCTION pg_temp.fees(p_t uuid)
RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(id || ':' || tier || ':' || amount_cents, ' ' ORDER BY id)
  FROM tournament_entry_fees WHERE tournament_id = p_t;
$$;

DO $$
DECLARE
  v_owner    uuid;
  v_stranger uuid;
  v_player   uuid;
  v_org      uuid;
  v_t        uuid;
  v_t2       uuid;
  v_count    int;
BEGIN
  v_owner    := test.account('fees-owner@test.local', 'Fee', 'Owner');
  v_stranger := test.account('fees-stranger@test.local', 'Str', 'Anger');
  v_player   := test.account('fees-player@test.local', 'Pla', 'Yer');
  v_org      := test.organization('FEES ORG');
  PERFORM test.grant(v_owner, 'owner', v_org);
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== E1 ===============================================================
  v_t := pg_temp.new_tournament(v_org, 'FEES DRAFT');
  PERFORM replace_tournament_entry_fees(v_t, v_owner, '[
    {"tier": "standard", "amount_cents": 5000},
    {"tier": "titled_players", "amount_cents": 0, "titles": ["GM", "IM"]},
    {"tier": "rating_based", "amount_cents": 3000, "max_rating": 1400},
    {"tier": "rating_based", "amount_cents": 4000, "min_rating": 1401, "max_rating": 1800},
    {"tier": "oku", "amount_cents": 2000}
  ]'::jsonb);
  IF pg_temp.fees(v_t) <> '1:standard:5000 2:titled_players:0 3:rating_based:3000 4:rating_based:4000 5:oku:2000' THEN
    RAISE EXCEPTION 'E1 FAIL: saved %', pg_temp.fees(v_t);
  END IF;
  PERFORM replace_tournament_entry_fees(v_t, v_owner, '[
    {"tier": "oku", "amount_cents": 1500},
    {"tier": "standard", "amount_cents": 6000}
  ]'::jsonb);
  IF pg_temp.fees(v_t) <> '1:oku:1500 2:standard:6000' THEN
    RAISE EXCEPTION 'E1 FAIL: the second call left %', pg_temp.fees(v_t);
  END IF;
  RAISE NOTICE 'E1 PASS — the whole set is saved and renumbered on every call';

  -- ===== E2 ===============================================================
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "standard", "amount_cents": 499}]'),
    '%chk_tournament_entry_fees_amount%', 'E2');
  PERFORM replace_tournament_entry_fees(v_t, v_owner, '[{"tier": "standard", "amount_cents": 0}]'::jsonb);
  PERFORM replace_tournament_entry_fees(v_t, v_owner, '[{"tier": "standard", "amount_cents": 500}]'::jsonb);
  RAISE NOTICE 'E2 PASS — a paid fee is at least RM5, and a free one is allowed';

  -- ===== E3 ===============================================================
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "titled_players", "amount_cents": 0}]'),
    '%chk_tournament_entry_fees_titles%', 'E3 titled without titles');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "standard", "amount_cents": 0, "max_rating": 1200}]'),
    '%chk_tournament_entry_fees_rating%', 'E3 standard with a rating band');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "rating_based", "amount_cents": 0, "min_rating": 1800, "max_rating": 1200}]'),
    '%chk_tournament_entry_fees_rating_range%', 'E3 rating band out of order');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "age_based", "amount_cents": 0, "min_age": 12, "max_age": 12}]'),
    '%chk_tournament_entry_fees_age_range%', 'E3 empty age band');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "nationality", "amount_cents": 0}]'),
    '%chk_tournament_entry_fees_nationality%', 'E3 nationality fee without a country');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "oku", "amount_cents": 0, "nationality": "MY"}]'),
    '%chk_tournament_entry_fees_nationality%', 'E3 two conditions on one fee');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "nationality", "amount_cents": 0, "nationality": "my"}]'),
    '%chk_tournament_entry_fees_nationality_iso%', 'E3 a country that is not an ISO code');
  PERFORM replace_tournament_entry_fees(v_t, v_owner,
    '[{"tier": "nationality", "amount_cents": 3000, "nationality": "MY"}, {"tier": "nationality", "amount_cents": 4000, "nationality": "SG"}]'::jsonb);
  IF (SELECT string_agg(nationality, ' ' ORDER BY id) FROM tournament_entry_fees WHERE tournament_id = v_t) <> 'MY SG' THEN
    RAISE EXCEPTION 'E3 FAIL: two nationality fees were not saved';
  END IF;
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "standard", "amount_cents": 0}, {"tier": "standard", "amount_cents": 500}]'),
    '%uq_tournament_entry_fees_one_unconditioned%', 'E3 two standard fees');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "oku", "amount_cents": 0}, {"tier": "oku", "amount_cents": 500}]'),
    '%uq_tournament_entry_fees_one_unconditioned%', 'E3 two OKU fees');
  RAISE NOTICE 'E3 PASS — conditions belong to their tier, bands are ordered, one standard and one OKU';

  -- ===== E4 ===============================================================
  PERFORM replace_tournament_entry_fees(v_t, v_owner, format('[{"tier": "standard", "amount_cents": 5000,
    "early_bird_until": %s, "early_bird_discount_cents": 4500,
    "late_from": %s, "late_fee_cents": 1000}]',
    to_json(now() + interval '5 days'), to_json(now() + interval '10 days'))::jsonb);
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, format('[{"tier": "standard", "amount_cents": 5000, "early_bird_until": %s, "early_bird_discount_cents": 4501}]',
      to_json(now() + interval '5 days'))),
    '%chk_tournament_entry_fees_early_bird_discount%', 'E4 early bird under RM5');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "standard", "amount_cents": 5000, "early_bird_discount_cents": 1000}]'),
    '%chk_tournament_entry_fees_early_bird_shape%', 'E4 discount without a date');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, format('[{"tier": "standard", "amount_cents": 0, "late_from": %s, "late_fee_cents": 500}]',
      to_json(now() + interval '5 days'))),
    '%chk_tournament_entry_fees_late_fee%', 'E4 late fee on a free fee');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, format('[{"tier": "standard", "amount_cents": 5000,
      "early_bird_until": %s, "early_bird_discount_cents": 1000, "late_from": %s, "late_fee_cents": 500}]',
      to_json(now() + interval '10 days'), to_json(now() + interval '5 days'))),
    '%chk_tournament_entry_fees_periods_order%', 'E4 early bird after the late fee starts');
  RAISE NOTICE 'E4 PASS — early bird keeps RM5, free fees have no periods, early bird ends first';

  -- ===== E5 ===============================================================
  PERFORM replace_tournament_entry_fees(v_t, v_owner, '[{"tier": "oku", "amount_cents": 1000}]'::jsonb);
  BEGIN
    PERFORM pg_temp.publish(v_t);
    SET CONSTRAINTS trg_tournament_entry_fees_standard IMMEDIATE;
    RAISE EXCEPTION 'E5 FAIL: a tournament without a standard fee was published';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'STANDARD_FEE_REQUIRED%' THEN RAISE; END IF;
  END;
  SET CONSTRAINTS trg_tournament_entry_fees_standard DEFERRED;
  PERFORM replace_tournament_entry_fees(v_t, v_owner, '[{"tier": "standard", "amount_cents": 1000}]'::jsonb);
  PERFORM pg_temp.publish(v_t);
  SET CONSTRAINTS trg_tournament_entry_fees_standard IMMEDIATE;
  BEGIN
    DELETE FROM tournament_entry_fees WHERE tournament_id = v_t;
    RAISE EXCEPTION 'E5 FAIL: a published tournament''s standard fee was removed';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'STANDARD_FEE_REQUIRED%' THEN RAISE; END IF;
  END;
  SET CONSTRAINTS trg_tournament_entry_fees_standard DEFERRED;
  RAISE NOTICE 'E5 PASS — a tournament leaves draft only with a standard fee, and keeps it';

  -- ===== E6 ===============================================================
  v_t2 := pg_temp.new_tournament(v_org, 'FEES AGE');
  SET CONSTRAINTS trg_tournament_entry_fees_age_cutoff IMMEDIATE;
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t2, v_owner, '[{"tier": "standard", "amount_cents": 1000}, {"tier": "age_based", "amount_cents": 500, "max_age": 12}]'),
    'AGE_CUTOFF_REQUIRED%', 'E6 age fee without a cutoff');
  UPDATE tournaments SET age_cutoff = 'january_1' WHERE id = v_t2;
  PERFORM replace_tournament_entry_fees(v_t2, v_owner,
    '[{"tier": "standard", "amount_cents": 1000}, {"tier": "age_based", "amount_cents": 500, "max_age": 12}]'::jsonb);
  PERFORM pg_temp.expect_error(
    format('UPDATE tournaments SET age_cutoff = NULL WHERE id = %L', v_t2),
    'AGE_CUTOFF_REQUIRED%', 'E6 clearing the cutoff');
  SET CONSTRAINTS trg_tournament_entry_fees_age_cutoff DEFERRED;
  RAISE NOTICE 'E6 PASS — an age_based fee needs the age cutoff, and keeps it';

  -- ===== E7 ===============================================================
  INSERT INTO registrations (tournament_id, player_id, entry_fee_id, status)
  VALUES (v_t, test.player_of(v_player), 1, 'pending_payment');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t, v_owner, '[{"tier": "standard", "amount_cents": 1000}]'),
    'ENTRY_FEES_FROZEN%', 'E7');
  RAISE NOTICE 'E7 PASS — the fees freeze at the first registration';

  -- ===== E8 ===============================================================
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t2, v_stranger, '[]'), 'FORBIDDEN%', 'E8 no permission');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(gen_random_uuid(), v_owner, '[]'), '%not found%', 'E8 no tournament');
  PERFORM pg_temp.expect_error(
    pg_temp.replace_sql(v_t2, v_owner, '{"standard": {"amount_cents": 0}}'),
    'INVALID_ENTRY_FEES%', 'E8 not an array');
  RAISE NOTICE 'E8 PASS — tournament.update required; missing tournament and non-array refused';

  -- ===== E9 ===============================================================
  PERFORM set_config('request.jwt.claims', '{"role": "anon"}', true);
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_count FROM tournament_entry_fees WHERE tournament_id IN (v_t, v_t2);
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'E9 FAIL: anon reads % fees (expected the published tournament''s 1)', v_count;
  END IF;
  RAISE NOTICE 'E9 PASS — anyone reads a published tournament''s fees, not a draft''s';

  -- ===== E10 ==============================================================
  -- v_t2 still has its January 1 cutoff and U12 fee from E6.
  PERFORM update_tournament(v_t2, v_owner,
    '{"name": "FEES NO AGE", "age_cutoff": null, "max_participants": 64}'::jsonb,
    '[{"tier": "standard", "amount_cents": 2000}]'::jsonb);
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  IF pg_temp.fees(v_t2) <> '1:standard:2000' OR NOT EXISTS (
    SELECT 1 FROM tournaments
    WHERE id = v_t2 AND name = 'FEES NO AGE' AND age_cutoff IS NULL AND max_participants = 64 AND rounds = 9
  ) THEN
    RAISE EXCEPTION 'E10 FAIL: saved fees %', pg_temp.fees(v_t2);
  END IF;
  PERFORM update_tournament(v_t2, v_owner, '{}'::jsonb, '[{"tier": "standard", "amount_cents": 2500}]'::jsonb);
  PERFORM update_tournament(v_t2, v_owner, '{"rounds": 7}'::jsonb);
  IF pg_temp.fees(v_t2) <> '1:standard:2500' OR (SELECT rounds FROM tournaments WHERE id = v_t2) <> 7 THEN
    RAISE EXCEPTION 'E10 FAIL: fees alone, then columns alone, left %', pg_temp.fees(v_t2);
  END IF;
  RAISE NOTICE 'E10 PASS — the last age fee and the cutoff go together, and either half can be saved alone';

  -- ===== E11 ==============================================================
  PERFORM pg_temp.expect_error(
    format('SELECT update_tournament(%L, %L, %L, %L)', v_t, v_owner,
      '{"name": "FEES RENAMED"}', '[{"tier": "standard", "amount_cents": 1000}]'),
    'ENTRY_FEES_FROZEN%', 'E11');
  IF (SELECT name FROM tournaments WHERE id = v_t) <> 'FEES DRAFT' THEN
    RAISE EXCEPTION 'E11 FAIL: refused fees still saved the name';
  END IF;
  RAISE NOTICE 'E11 PASS — refused fees undo the rest of the edit';

  -- ===== E12 ==============================================================
  PERFORM pg_temp.expect_error(
    format('SELECT update_tournament(%L, %L, %L)', v_t2, v_stranger, '{"rounds": 5}'),
    'FORBIDDEN%', 'E12 no permission');
  PERFORM pg_temp.expect_error(
    format('SELECT update_tournament(%L, %L, %L)', gen_random_uuid(), v_owner, '{"rounds": 5}'),
    '%not found%', 'E12 no tournament');
  PERFORM pg_temp.expect_error(
    format('SELECT update_tournament(%L, %L, %L)', v_t2, v_owner, '{"rounds": 5, "status": "published"}'),
    'INVALID_TOURNAMENT_COLUMNS: status %', 'E12 a column an edit cannot change');
  PERFORM pg_temp.expect_error(
    format('SELECT update_tournament(%L, %L, %L)', v_t2, v_owner, '["rounds"]'),
    'INVALID_TOURNAMENT_COLUMNS%', 'E12 not an object');
  RAISE NOTICE 'E12 PASS — tournament.update required; only editable columns are taken';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
