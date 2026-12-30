-- =============================================================================
-- DB regression test for archived tournaments (#620):
--   * tournament_is_archived: ended 31 venue-days ago is archived, 30 is not,
--     judged in each venue's own timezone (the same boundary as
--     isPubliclyListed / PAST_WINDOW_DAYS in src/lib/tournaments/listing.ts)
--   * search_archived_tournaments lists only published archived tournaments,
--     newest end first, with the total on every row; it filters by name or
--     organizer (wildcards matched literally), state, format and year, and
--     pages with limit/offset; the format filter reads the time control
--     category (rapid, blitz or classical)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs. A failing
-- assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org     uuid;
  v_kl      date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_names   text;
  v_total   bigint;
  v_count   integer;

BEGIN
  -- ===== A1: the boundary ===================================================
  IF tournament_is_archived(v_kl - 30, 'Asia/Kuala_Lumpur') THEN
    RAISE EXCEPTION 'A1 FAIL: a tournament that ended 30 days ago is archived';
  END IF;
  IF NOT tournament_is_archived(v_kl - 31, 'Asia/Kuala_Lumpur') THEN
    RAISE EXCEPTION 'A1 FAIL: a tournament that ended 31 days ago is not archived';
  END IF;
  IF tournament_is_archived((now() AT TIME ZONE 'Asia/Jayapura')::date - 30, 'Asia/Jayapura') THEN
    RAISE EXCEPTION 'A1 FAIL: the boundary isn''t read in the venue''s zone';
  END IF;
  RAISE NOTICE 'A1 PASS — archived from 31 venue-days after the end';

  -- ===== A2: what the search lists =========================================
  v_org := test.organization('Penang 100% Chess_Club');
  -- Publishing fixes the commission from the organization's pricing plan.
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- Not "ARCH": the seed's "(March 2027)" tournaments would match it.
  INSERT INTO tournaments (
    organization_id, name, slug, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status,
    published_at, registration_closed_at
  )
  SELECT v_org, n, lower(replace(n, ' ', '-')), 'Venue', st, 'George Town',
         e - 1, e, (e - 2)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur',
         f::time_control_category, 7, 'swiss',
         b, 0,
         50, s::tournament_status,
         (e - 3)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur',
         (e - 2)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur'
  FROM (VALUES
    ('ARCHTEST Old Rapid',   v_kl - 400, 'Penang',   'rapid',     15, 'published'),
    ('ARCHTEST Older Blitz', v_kl - 800, 'Selangor', 'blitz',     5,  'published'),
    ('ARCHTEST Just In',     v_kl - 31,  'Selangor', 'classical', 90, 'published'),
    ('ARCHTEST Recent',      v_kl - 30,  'Selangor', 'rapid',     15, 'published'),
    ('ARCHTEST Called Off',  v_kl - 100, 'Selangor', 'rapid',     15, 'cancelled')
  ) AS x(n, e, st, f, b, s);

  SELECT string_agg(name, ',' ORDER BY rn), max(total_count) INTO v_names, v_total
  FROM (
    SELECT name, total_count, row_number() OVER () AS rn
    FROM search_archived_tournaments('ARCHTEST')
  ) r;
  IF v_names IS DISTINCT FROM 'ARCHTEST Just In,ARCHTEST Old Rapid,ARCHTEST Older Blitz' OR v_total <> 3 THEN
    RAISE EXCEPTION 'A2 FAIL: expected the three archived published tournaments newest first, got % (total %)', v_names, v_total;
  END IF;
  RAISE NOTICE 'A2 PASS — only archived, published tournaments, newest end first';

  -- ===== A3: filters and paging ============================================
  SELECT count(*) INTO v_count FROM search_archived_tournaments('archtest', 'Penang');
  IF v_count <> 1 THEN RAISE EXCEPTION 'A3 FAIL: state filter (% rows)', v_count; END IF;

  SELECT count(*) INTO v_count FROM search_archived_tournaments('ARCHTEST', NULL, 'Blitz');
  IF v_count <> 1 THEN RAISE EXCEPTION 'A3 FAIL: format filter (% rows)', v_count; END IF;

  SELECT count(*) INTO v_count
    FROM search_archived_tournaments('ARCHTEST', NULL, NULL, extract(year FROM v_kl - 800)::integer);
  IF v_count < 1 THEN RAISE EXCEPTION 'A3 FAIL: year filter found nothing'; END IF;

  SELECT count(*) INTO v_count FROM search_archived_tournaments('100% chess_club');
  IF v_count <> 3 THEN RAISE EXCEPTION 'A3 FAIL: organizer search (% rows)', v_count; END IF;

  SELECT count(*) INTO v_count FROM search_archived_tournaments('100_ chess%club');
  IF v_count <> 0 THEN RAISE EXCEPTION 'A3 FAIL: wildcards were not matched literally (% rows)', v_count; END IF;

  SELECT string_agg(name, ','), max(total_count) INTO v_names, v_total
    FROM search_archived_tournaments('ARCHTEST', NULL, NULL, NULL, 1, 1);
  IF v_names IS DISTINCT FROM 'ARCHTEST Old Rapid' OR v_total <> 3 THEN
    RAISE EXCEPTION 'A3 FAIL: page 2 of size 1 should be ARCHTEST Old Rapid of 3, got % of %', v_names, v_total;
  END IF;
  RAISE NOTICE 'A3 PASS — name/organizer, state, format and year filters, literal wildcards, paging';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
