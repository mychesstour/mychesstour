-- =============================================================================
-- DB regression test for private OKU status and OKU prizes (#1180):
--   V1  oku_verified answers only the player, whoever acts for them, and the
--       server; a signed-out visitor and an unrelated user get false
--   K1  replace_tournament_prizes stores is_oku, off by default; the name of a
--       category doesn't make it an OKU prize
--   K2  once a player has paid, a category already there keeps its is_oku, and
--       a new OKU category can still be added
--   W1  record_tournament_winner takes only a player whose card is approved for
--       an OKU prize, and anyone for the others
--   N1  public_tournament_winners names the winner of an OKU prize only under a
--       consent that covers it: not one to the older wording, and not one that
--       was withdrawn. The recorded winner stays, and so does the winner of
--       another prize. The prize of a player whose account
--       is deleted is listed without a name
--   N2  clients can't read who won from the table, and an unpublished
--       tournament shows no winners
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

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(p_got, 'nothing');
  END IF;
END $$;

-- What a request with this role and user gets for p_player's OKU status.
CREATE FUNCTION pg_temp.oku_as(p_role text, p_user uuid, p_player uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  v_result boolean;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', p_role))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  SELECT oku_verified(p) INTO v_result FROM players p WHERE id = p_player;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN v_result;
END $$;

CREATE FUNCTION pg_temp.winners(p_t uuid) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  SET LOCAL ROLE anon;
  SELECT COALESCE(string_agg(first_name, ',' ORDER BY first_name), 'none')
    INTO v_result FROM public_tournament_winners(p_t);
  RESET ROLE;
  RETURN v_result;
END $$;

DO $$
DECLARE
  v_today     date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_org       uuid := test.organization('OKU ORG');
  v_owner     uuid := test.account('oku-owner@example.com', 'Owner');
  v_player    uuid := test.account('oku-player@example.com', 'Verified');
  v_other     uuid := test.account('oku-other@example.com', 'Other');
  v_guardian  uuid := test.account('oku-guardian@example.com', 'Guardian');
  v_child     uuid;
  v_t         uuid;
  v_oku       uuid;
  v_open      uuid;
  v_named     uuid;
  v_status    text;
  v_err       text;
BEGIN
  PERFORM test.grant(v_owner, 'owner', v_org);
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_child := (test.create_dependent(v_guardian, 'Child', 'Kid', (v_today - interval '10 years')::date,
    'parent', 'minor', '2026-12-29') ->> 'dependent_id')::uuid;

  INSERT INTO oku_verifications (player_id, document_path, submitted_by, status, reviewed_at)
  VALUES
    (test.pid(v_player), 'players/' || test.pid(v_player) || '/oku/1.png', v_player, 'approved', now()),
    (v_child, 'players/' || v_child || '/oku/1.png', v_guardian, 'approved', now());

  -- ===== V1 ================================================================
  IF NOT pg_temp.oku_as('authenticated', v_player, test.pid(v_player))
     OR NOT pg_temp.oku_as('authenticated', v_guardian, v_child)
     OR NOT pg_temp.oku_as('service_role', NULL, test.pid(v_player)) THEN
    RAISE EXCEPTION 'V1 FAIL: the player, their guardian and the server see an approved card';
  END IF;
  IF pg_temp.oku_as('anon', NULL, test.pid(v_player))
     OR pg_temp.oku_as('authenticated', v_other, test.pid(v_player))
     OR pg_temp.oku_as('authenticated', v_owner, v_child) THEN
    RAISE EXCEPTION 'V1 FAIL: a stranger learned a player''s OKU status';
  END IF;
  IF pg_temp.oku_as('authenticated', v_other, test.pid(v_other)) THEN
    RAISE EXCEPTION 'V1 FAIL: a player without a card reads as verified';
  END IF;
  RAISE NOTICE 'V1 PASS — only the player, whoever acts for them and the server learn OKU status';

  -- ===== K1 ================================================================
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'OKU Prizes', 'Venue', 'Selangor', 'Shah Alam',
    v_today - 2, v_today - 1, (v_today - 3)::timestamptz,
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'oku-' || gen_random_uuid(), (v_today - 5)::timestamptz, (v_today - 3)::timestamptz
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
    VALUES (v_t, 1, 'standard', 10000);

  PERFORM replace_tournament_prizes(v_t, v_owner, '[
    {"name": "Open", "prizes": [{"placement": 1, "cash_cents": 30000}]},
    {"name": "OKU", "prizes": [{"placement": 1, "cash_cents": 10000}]},
    {"name": "Best Player with a Card", "is_oku": true, "prizes": [{"items": ["medal"]}]}
  ]');
  SELECT string_agg(name || ':' || is_oku, ' ' ORDER BY sort_order) INTO v_status
    FROM tournament_prize_categories WHERE tournament_id = v_t;
  PERFORM pg_temp.expect('K1', v_status, 'Open:false OKU:false Best Player with a Card:true');
  RAISE NOTICE 'K1 PASS — the organizer marks an OKU prize; its name doesn''t';

  -- ===== K2 ================================================================
  PERFORM test.paid_registration(v_t, 10000, v_player);
  PERFORM pg_temp.expect('K2 off', pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_t, v_owner, '[
    {"name": "Open", "prizes": [{"placement": 1, "cash_cents": 30000}]},
    {"name": "OKU", "prizes": [{"placement": 1, "cash_cents": 10000}]},
    {"name": "Best Player with a Card", "prizes": [{"items": ["medal"]}]}]')), '%PRIZES_REDUCED%');
  PERFORM pg_temp.expect('K2 on', pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_t, v_owner, '[
    {"name": "Open", "is_oku": true, "prizes": [{"placement": 1, "cash_cents": 30000}]},
    {"name": "OKU", "prizes": [{"placement": 1, "cash_cents": 10000}]},
    {"name": "Best Player with a Card", "is_oku": true, "prizes": [{"items": ["medal"]}]}]')), '%PRIZES_REDUCED%');
  PERFORM replace_tournament_prizes(v_t, v_owner, '[
    {"name": "Open", "prizes": [{"placement": 1, "cash_cents": 30000}]},
    {"name": "OKU", "prizes": [{"placement": 1, "cash_cents": 10000}]},
    {"name": "Best Player with a Card", "is_oku": true, "prizes": [{"items": ["medal"]}]},
    {"name": "Best OKU Junior", "is_oku": true, "prizes": [{"items": ["trophy"]}]}]');
  RAISE NOTICE 'K2 PASS — once paid, a category keeps its mark and new OKU prizes can be added';

  -- ===== W1 ================================================================
  PERFORM test.paid_registration(v_t, 10000, v_other);
  SELECT p.id INTO v_oku FROM tournament_prizes p JOIN tournament_prize_categories c ON c.id = p.category_id
    WHERE p.tournament_id = v_t AND c.name = 'Best Player with a Card';
  SELECT p.id INTO v_named FROM tournament_prizes p JOIN tournament_prize_categories c ON c.id = p.category_id
    WHERE p.tournament_id = v_t AND c.name = 'OKU';
  SELECT p.id INTO v_open FROM tournament_prizes p JOIN tournament_prize_categories c ON c.id = p.category_id
    WHERE p.tournament_id = v_t AND c.name = 'Open';

  FOREACH v_status IN ARRAY ARRAY['none', 'pending', 'rejected'] LOOP
    DELETE FROM oku_verifications WHERE player_id = test.pid(v_other);
    IF v_status <> 'none' THEN
      INSERT INTO oku_verifications (player_id, document_path, submitted_by, status, reviewed_at, review_note)
      VALUES (test.pid(v_other), 'players/' || test.pid(v_other) || '/oku/1.png', v_other,
              v_status::approval_status,
              CASE WHEN v_status = 'rejected' THEN now() END,
              CASE WHEN v_status = 'rejected' THEN 'Unreadable' END);
    END IF;
    v_err := pg_temp.error_of(format('SELECT record_tournament_winner(%L, %L, %L, %L)',
      v_t, v_oku, test.pid(v_other), v_owner));
    PERFORM pg_temp.expect('W1 ' || v_status, v_err, 'P0001 TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_oku');
  END LOOP;
  PERFORM record_tournament_winner(v_t, v_named, test.pid(v_other), v_owner);
  PERFORM record_tournament_winner(v_t, v_oku, test.pid(v_player), v_owner);
  RAISE NOTICE 'W1 PASS — only a player with an approved card can win an OKU prize';

  -- ===== N1 ================================================================
  PERFORM pg_temp.expect('N1 no consent', pg_temp.winners(v_t), 'Other');
  PERFORM record_sensitive_data_consent(test.pid(v_player), 'health', true, '2026-11-19', v_player);
  PERFORM pg_temp.expect('N1 older wording', pg_temp.winners(v_t), 'Other');
  PERFORM record_sensitive_data_consent(test.pid(v_player), 'health', true, '2026-12-29', v_player);
  PERFORM pg_temp.expect('N1 current wording', pg_temp.winners(v_t), 'Other,Verified');
  PERFORM record_sensitive_data_consent(test.pid(v_player), 'health', false, NULL, v_player);
  PERFORM pg_temp.expect('N1 withdrawn', pg_temp.winners(v_t), 'Other');
  IF NOT EXISTS (SELECT 1 FROM tournament_prizes WHERE id = v_oku AND winner = test.pid(v_player)) THEN
    RAISE EXCEPTION 'N1 FAIL: withdrawing consent removed the recorded winner';
  END IF;

  -- The same player's other prizes don't depend on the consent.
  PERFORM remove_tournament_winner(v_t, v_oku, v_owner);
  PERFORM record_tournament_winner(v_t, v_open, test.pid(v_player), v_owner);
  PERFORM pg_temp.expect('N1 another prize', pg_temp.winners(v_t), 'Other,Verified');
  RAISE NOTICE 'N1 PASS — an OKU prize names its winner only while their consent covers it';

  UPDATE users SET deleted_at = now() WHERE id = v_other;
  PERFORM pg_temp.expect('N1 deleted account', pg_temp.winners(v_t), 'Verified');
  IF NOT EXISTS (SELECT 1 FROM public_tournament_winners(v_t)
                 WHERE prize_id = v_named AND player_id IS NULL AND first_name IS NULL) THEN
    RAISE EXCEPTION 'N1 FAIL: the prize of a deleted winner is missing or still names them';
  END IF;
  UPDATE users SET deleted_at = NULL WHERE id = v_other;

  -- ===== N2 ================================================================
  SET LOCAL ROLE anon;
  v_err := pg_temp.error_of('SELECT winner FROM tournament_prizes');
  RESET ROLE;
  PERFORM pg_temp.expect('N2 anon', v_err, '42501%');
  SET LOCAL ROLE authenticated;
  v_err := pg_temp.error_of('SELECT winner_entered_at FROM tournament_prizes');
  RESET ROLE;
  PERFORM pg_temp.expect('N2 authenticated', v_err, '42501%');
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_t;
  PERFORM pg_temp.expect('N2 not published', pg_temp.winners(v_t), 'none');
  RAISE NOTICE 'N2 PASS — who won is read only through public_tournament_winners';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
