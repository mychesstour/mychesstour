-- =============================================================================
-- DB regression test for prize categories (#1106):
--   C1  names and positions: no blank name, no name twice in a tournament
--       whatever its case or spacing, no position twice or below 0; another
--       tournament can reuse both
--   C2  a prize's category is its own tournament's; deleting a category takes
--       its prizes, deleting a tournament its categories
--   S1  RLS: categories show wherever the tournament shows; clients write
--       nothing
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_tournament(p_org uuid, p_name text, p_status text) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  )
  SELECT p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
         d.start_date, d.start_date, d.start_date::timestamptz - interval '2 days',
         'classical', 9, 'swiss', 90, 30, 100,
         p_status::tournament_status,
         CASE WHEN p_status <> 'draft' THEN 't-' || gen_random_uuid() END,
         CASE WHEN p_status <> 'draft' THEN now() END,
         CASE WHEN p_status <> 'draft' THEN d.start_date::timestamptz - interval '2 days' END
  FROM (SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date + 30 AS start_date) d
  RETURNING id;
$$;

CREATE FUNCTION pg_temp.add_category(p_t uuid, p_name text, p_position integer) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournament_prize_categories (tournament_id, name, sort_order)
  VALUES (p_t, p_name, p_position::smallint)
  RETURNING id;
$$;

-- Runs a statement and fails unless it raises an error like p_like.
CREATE FUNCTION pg_temp.expect_error(p_label text, p_sql text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_err text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(v_err, 'no error');
  END IF;
END $$;

DO $$
DECLARE
  v_org           uuid := test.organization('PC ORG');
  v_owner         uuid;
  v_member_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_member        uuid;
  v_published     uuid;
  v_draft         uuid;
  v_open          uuid;
  v_junior        uuid;
  v_draft_open    uuid;
  v_seen          uuid[];
BEGIN
  v_owner  := test.account('pc-owner@test.local', 'O', 'T');
  v_member := test.account('pc-member@test.local', 'M', 'T', v_member_auth);
  PERFORM test.account('pc-outsider@test.local', 'X', 'T', v_outsider_auth);
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_member, id FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  v_published := pg_temp.make_tournament(v_org, 'PC PUBLISHED', 'published');
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
    VALUES (v_published, 1, 'standard', 10000);
  v_draft := pg_temp.make_tournament(v_org, 'PC DRAFT', 'draft');

  -- ===== C1: names and positions ===========================================
  v_open   := pg_temp.add_category(v_published, 'Open', 0);
  v_junior := pg_temp.add_category(v_published, 'Best Junior', 1);

  PERFORM pg_temp.expect_error('C1 ' || label,
    format('SELECT pg_temp.add_category(%L, %L, %L)', v_published, name, pos), expected)
  FROM (VALUES
    ('blank name',        '   ',      2, '23514%chk_tournament_prize_categories_name%'),
    ('same name',         'Open',     2, '23505%uq_tournament_prize_categories_name%'),
    ('case and spacing',  '  oPEN  ', 2, '23505%uq_tournament_prize_categories_name%'),
    ('same position',     'U12',      1, '23505%uq_tournament_prize_categories_sort_order%'),
    ('negative position', 'U12',     -1, '23514%chk_tournament_prize_categories_sort_order%')
  ) AS v(label, name, pos, expected);

  v_draft_open := pg_temp.add_category(v_draft, 'Open', 0);
  RAISE NOTICE 'C1 PASS — names and positions are unique within a tournament, not across them';

  -- ===== C2: categories, their prizes and their tournament =================
  PERFORM pg_temp.expect_error('C2 another tournament''s category',
    format('INSERT INTO tournament_prizes (tournament_id, category_id, placement, cash_cents) VALUES (%L, %L, 1, 10000)',
      v_draft, v_open), '23503%');

  INSERT INTO tournament_prizes (tournament_id, category_id, placement, cash_cents)
  VALUES (v_published, v_open, 1, 30000), (v_published, v_junior, 1, 10000);
  DELETE FROM tournament_prize_categories WHERE id = v_junior;
  IF (SELECT array_agg(category_id) FROM tournament_prizes WHERE tournament_id = v_published)
       IS DISTINCT FROM ARRAY[v_open] THEN
    RAISE EXCEPTION 'C2 FAIL: deleting a category should take its prizes and no others';
  END IF;
  RAISE NOTICE 'C2 PASS — a prize follows its category, in its own tournament';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '{"role": "anon"}', true);
  SELECT array_agg(id) INTO v_seen FROM tournament_prize_categories WHERE tournament_id IN (v_published, v_draft);
  RESET ROLE;
  IF v_seen IS DISTINCT FROM ARRAY[v_open] THEN
    RAISE EXCEPTION 'S1 FAIL: a visitor should see the published tournament''s categories only (saw %)', v_seen;
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  SELECT array_agg(id) INTO v_seen FROM tournament_prize_categories WHERE tournament_id IN (v_published, v_draft);
  IF v_seen IS DISTINCT FROM ARRAY[v_open] THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider should see the published tournament''s categories only (saw %)', v_seen;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_prize_categories WHERE id IN (v_open, v_draft_open)) <> 2 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an org member should see the categories of its draft and published tournaments';
  END IF;

  PERFORM pg_temp.expect_error('S1 client insert',
    format('SELECT pg_temp.add_category(%L, %L, 5)', v_draft, 'U12'), '42501%');
  PERFORM pg_temp.expect_error('S1 client update',
    format('UPDATE tournament_prize_categories SET name = %L WHERE id = %L', 'Main', v_draft_open), '42501%');
  PERFORM pg_temp.expect_error('S1 client delete',
    format('DELETE FROM tournament_prize_categories WHERE id = %L', v_draft_open), '42501%');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — categories show with their tournament; clients write nothing';

  -- ===== C2, the other half: last, as it removes the draft ==================
  DELETE FROM tournaments WHERE id = v_draft;
  IF EXISTS (SELECT 1 FROM tournament_prize_categories WHERE id = v_draft_open) THEN
    RAISE EXCEPTION 'C2 FAIL: deleting a tournament should take its categories';
  END IF;
  RAISE NOTICE 'C2 PASS — a deleted tournament takes its categories';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
