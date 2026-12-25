-- =============================================================================
-- DB regression test for tournament_details (#1103): the private part of a
-- tournament, one row per tournament.
--
-- Covers:
--   D1  inserting a tournament creates its details row, with no commission
--       terms while it is a draft
--   D2  publishing fixes the terms of the organization's latest pricing plan,
--       rate and minimum, into the details row
--   D3  a tournament published before a change's effective date keeps the
--       old terms; one published after it takes the new ones
--   D4  fixed terms can't change or be cleared; re-saving them unchanged can
--   D5  a row inserted already published takes the schedule's terms
--   D6  an organization with no pricing plan can't publish
--   D7  published_by can't be set before the tournament is published
--   D8  the beneficiary can't be the organizing organization
--   D9  the nominated organization's owner reads the row while nominated;
--       its admin, another organization's owner and a visitor don't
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

CREATE FUNCTION pg_temp.terms(p_t uuid)
RETURNS text
LANGUAGE sql AS $$
  SELECT COALESCE(commission_rate::text, '-') || '/' || COALESCE(commission_min_cents::text, '-')
  FROM tournament_details WHERE tournament_id = p_t;
$$;

DO $$
DECLARE
  v_admin     uuid;
  v_publisher uuid;
  v_org       uuid;
  v_sports    uuid;
  v_bare      uuid;
  v_draft     uuid;
  v_before    uuid;
  v_after     uuid;
  v_inserted  uuid;
  v_change    commission_rates;
  v_nominee   uuid;
  v_reader    record;
  v_seen      integer;
BEGIN
  v_admin     := test.admin('details-admin@test.local');
  v_publisher := test.account('details-publisher@test.local', 'Pub', 'Lisher');
  v_org       := test.organization('DETAILS ORG');
  v_sports    := test.organization('DETAILS SPORTS BODY');
  v_bare      := test.organization('DETAILS NO PLAN');
  -- The sports body started on the standard plan; its latest plan counts.
  INSERT INTO organization_pricing_plans (organization_id, plan, created_at)
  VALUES (v_sports, 'standard', now() - interval '1 day');
  INSERT INTO organization_pricing_plans (organization_id, plan)
  VALUES (v_org, 'standard'), (v_sports, 'sports_body');

  -- The migrations seed standard at 7% and sports_body at 5%, each with a
  -- RM2 minimum.
  IF (SELECT rate::text || '/' || min_cents FROM commission_rate_at('standard', now())) <> '7.00/200'
     OR (SELECT rate::text || '/' || min_cents FROM commission_rate_at('sports_body', now())) <> '5.00/200' THEN
    RAISE EXCEPTION 'SETUP FAIL: the seeded commission terms changed';
  END IF;

  -- ===== D1 ===============================================================
  v_draft := pg_temp.new_tournament(v_org, 'DETAILS DRAFT');
  IF pg_temp.terms(v_draft) IS DISTINCT FROM '-/-' THEN
    RAISE EXCEPTION 'D1 FAIL: a new draft''s details row is %, expected one with no terms', pg_temp.terms(v_draft);
  END IF;
  RAISE NOTICE 'D1 PASS — a new tournament gets its details row, with no terms while a draft';

  -- ===== D2 ===============================================================
  PERFORM pg_temp.publish(v_draft);
  IF pg_temp.terms(v_draft) <> '7.00/200' THEN
    RAISE EXCEPTION 'D2 FAIL: published at % (expected 7.00/200)', pg_temp.terms(v_draft);
  END IF;
  v_before := pg_temp.new_tournament(v_sports, 'DETAILS SPORTS');
  PERFORM pg_temp.publish(v_before);
  IF pg_temp.terms(v_before) <> '5.00/200' THEN
    RAISE EXCEPTION 'D2 FAIL: a sports body published at % (expected its latest plan''s 5.00/200)',
      pg_temp.terms(v_before);
  END IF;
  RAISE NOTICE 'D2 PASS — publishing fixes the latest plan''s rate and minimum';

  -- ===== D3 ===============================================================
  v_change := schedule_commission_change('standard', 9, 300, now() + interval '30 days', v_admin);
  v_before := pg_temp.new_tournament(v_org, 'DETAILS BEFORE');
  PERFORM pg_temp.publish(v_before);
  -- now() can't move inside one transaction, so the 30 days pass by bringing
  -- the change's effective date forward to now instead.
  UPDATE commission_rates SET effective_at = now() WHERE id = v_change.id;
  v_after := pg_temp.new_tournament(v_org, 'DETAILS AFTER');
  PERFORM pg_temp.publish(v_after);
  IF pg_temp.terms(v_before) <> '7.00/200' OR pg_temp.terms(v_after) <> '9.00/300' THEN
    RAISE EXCEPTION 'D3 FAIL: published before % / after % (expected 7.00/200 / 9.00/300)',
      pg_temp.terms(v_before), pg_temp.terms(v_after);
  END IF;
  IF pg_temp.terms(v_draft) <> '7.00/200' THEN
    RAISE EXCEPTION 'D3 FAIL: the change moved an already published tournament to %', pg_temp.terms(v_draft);
  END IF;
  RAISE NOTICE 'D3 PASS — published before the change keeps 7%%, published after it pays 9%%';

  -- ===== D4 ===============================================================
  PERFORM pg_temp.expect_error(
    format('UPDATE tournament_details SET commission_rate = 9 WHERE tournament_id = %L', v_draft),
    'COMMISSION_RATE_FIXED%', 'D4 (rate)');
  PERFORM pg_temp.expect_error(
    format('UPDATE tournament_details SET commission_min_cents = 0 WHERE tournament_id = %L', v_draft),
    'COMMISSION_RATE_FIXED%', 'D4 (minimum)');
  PERFORM pg_temp.expect_error(
    format('UPDATE tournament_details SET commission_rate = NULL, commission_min_cents = NULL WHERE tournament_id = %L', v_draft),
    'COMMISSION_RATE_FIXED%', 'D4 (clear)');
  UPDATE tournament_details SET commission_rate = 7, commission_min_cents = 200 WHERE tournament_id = v_draft;
  RAISE NOTICE 'D4 PASS — fixed terms cannot be edited or cleared, only re-saved';

  -- ===== D5 ===============================================================
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'DETAILS INSERTED', 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 't-' || gen_random_uuid(), now(), now() + interval '20 days'
  ) RETURNING id INTO v_inserted;
  IF pg_temp.terms(v_inserted) <> '9.00/300' THEN
    RAISE EXCEPTION 'D5 FAIL: inserted published at % (expected 9.00/300)', pg_temp.terms(v_inserted);
  END IF;
  RAISE NOTICE 'D5 PASS — a row inserted as published takes the schedule''s terms';

  -- ===== D6 ===============================================================
  v_after := pg_temp.new_tournament(v_bare, 'DETAILS NO PLAN');
  PERFORM pg_temp.expect_error(
    format('SELECT pg_temp.publish(%L)', v_after),
    'NO_PRICING_PLAN%', 'D6');
  RAISE NOTICE 'D6 PASS — no pricing plan, no publishing';

  -- ===== D7 ===============================================================
  v_after := pg_temp.new_tournament(v_org, 'DETAILS UNPUBLISHED');
  BEGIN
    UPDATE tournament_details SET published_by = v_publisher WHERE tournament_id = v_after;
    SET CONSTRAINTS trg_tournament_details_published_by IMMEDIATE;
    RAISE EXCEPTION 'D7 FAIL: published_by was set on a draft';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'PUBLISHED_BY_BEFORE_PUBLISH%' THEN
      RAISE EXCEPTION 'D7 FAIL: unexpected error: %', SQLERRM;
    END IF;
  END;
  SET CONSTRAINTS trg_tournament_details_published_by DEFERRED;
  UPDATE tournament_details SET published_by = v_publisher WHERE tournament_id = v_draft;
  SET CONSTRAINTS trg_tournament_details_published_by IMMEDIATE;
  SET CONSTRAINTS trg_tournament_details_published_by DEFERRED;
  RAISE NOTICE 'D7 PASS — published_by only once the tournament is published';

  -- ===== D8 ===============================================================
  PERFORM pg_temp.expect_error(
    format('UPDATE tournament_details SET beneficiary_organization_id = %L WHERE tournament_id = %L', v_org, v_draft),
    'NOMINATION_SELF%', 'D8');
  IF (SELECT beneficiary_organization_id FROM tournament_details WHERE tournament_id = v_draft) IS NOT NULL THEN
    RAISE EXCEPTION 'D8 FAIL: the organizing organization became its own beneficiary';
  END IF;
  RAISE NOTICE 'D8 PASS — the beneficiary is never the organizing organization';

  -- ===== D9 ===============================================================
  v_nominee := test.organization('DETAILS NOMINEE');
  UPDATE tournament_details SET beneficiary_organization_id = v_nominee WHERE tournament_id = v_draft;
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('nominee owner', test.account('details-nominee-owner@test.local', 'N', 'O'), 'owner', v_nominee, 1),
      ('nominee admin', test.account('details-nominee-admin@test.local', 'N', 'A'), 'admin', v_nominee, 0),
      ('other owner',   test.account('details-other-owner@test.local', 'O', 'O'),   'owner', v_bare,    0)
    ) AS r(label, user_id, role, org_id, expected)
  LOOP
    PERFORM test.grant(v_reader.user_id, v_reader.role, v_reader.org_id);
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_reader.user_id, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO v_seen FROM tournament_details WHERE tournament_id = v_draft;
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '{}', true);
    IF v_seen <> v_reader.expected THEN
      RAISE EXCEPTION 'D9 FAIL: % sees % rows, expected %', v_reader.label, v_seen, v_reader.expected;
    END IF;
  END LOOP;
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_seen FROM tournament_details;
  RESET ROLE;
  IF v_seen <> 0 THEN
    RAISE EXCEPTION 'D9 FAIL: a visitor sees % rows', v_seen;
  END IF;

  -- Clearing the nomination ends the access.
  UPDATE tournament_details SET beneficiary_organization_id = NULL WHERE tournament_id = v_draft;
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', (SELECT s.user_id FROM organization_staff s JOIN roles r ON r.id = s.role_id
            WHERE s.organization_id = v_nominee AND r.name = 'owner'),
    'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_seen FROM tournament_details WHERE tournament_id = v_draft;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  IF v_seen <> 0 THEN
    RAISE EXCEPTION 'D9 FAIL: the owner still sees the row after the nomination was cleared';
  END IF;
  RAISE NOTICE 'D9 PASS — only the nominated organization''s owner reads the row, while nominated';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
