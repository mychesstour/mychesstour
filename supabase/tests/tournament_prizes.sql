-- =============================================================================
-- DB regression test for tournament prizes and their winners (#831, #1107):
--   F1  replace_tournament_prizes stores categories and prizes in order,
--       replaces them on a second call, and refuses what the table refuses
--       (bad JSON, an empty category, a repeated placement, a prize with no value, a caller
--       without tournament.update, a missing tournament); declares_prizes
--   U1  update_tournament saves the prizes with the rest of an edit, or
--       nothing at all
--   R1  record_tournament_winner: one winner per prize, one prize per player
--   R2  every refusal: not published, cancelled, cancellation pending, before
--       the last day, results final, a pending or missing registration,
--       another tournament's prize, a caller without winner.update
--   R3  the window: open from the last day of play to the 2nd day after it;
--       results_final_on is the 3rd day
--   F2  a tournament with a recorded winner can't change its prizes
--   F3  once a player has paid, prizes can only be added to: more cash, items,
--       placements and categories
--   X1  remove_tournament_winner: another tournament's prize, twice, re-entry,
--       refused once the results are final
--   A1  entries and removals are audited under the organization
--   S1  RLS: prizes show wherever the tournament shows, and winners through
--       public_tournament_winners; clients write nothing and can't call the
--       other functions
--   D1  deleting a winner's account keeps the prize and when the winner was
--       entered, and clears the winner and who entered it
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
--
-- Prizes on every tournament: Open 1st RM300, Open 2nd a trophy, and the
-- special "Best Junior" (a medal).
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.prizes() RETURNS jsonb
LANGUAGE sql AS $$
  SELECT '[
    {"name": "Open", "prizes": [
      {"placement": 1, "cash_cents": 30000},
      {"placement": 2, "items": ["trophy"]}]},
    {"name": "Best Junior", "prizes": [{"items": ["medal"]}]}
  ]'::jsonb;
$$;

-- Dates count from today at the venue, the day the functions compare against.
CREATE FUNCTION pg_temp.make_tournament(
  p_org uuid, p_owner uuid, p_name text, p_end_offset integer, p_status text
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_t     uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    v_today + p_end_offset - 1, v_today + p_end_offset,
    (v_today + p_end_offset - 1)::timestamptz - interval '1 day',
    'classical', 9, 'swiss', 90, 30, 100,
    p_status::tournament_status,
    CASE WHEN p_status <> 'draft' THEN 't-' || gen_random_uuid() END,
    CASE WHEN p_status <> 'draft' THEN (v_today + p_end_offset - 1)::timestamptz - interval '2 days' END,
    CASE WHEN p_status <> 'draft' THEN (v_today + p_end_offset - 1)::timestamptz - interval '1 day' END
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
    VALUES (v_t, 1, 'standard', 10000);
  PERFORM replace_tournament_prizes(v_t, p_owner, pg_temp.prizes());
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.register(p_player uuid, p_t uuid, p_confirmed boolean DEFAULT true) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO registrations (tournament_id, player_id, entry_fee_id, status, confirmed_at)
  VALUES (p_t, p_player, 1,
          CASE WHEN p_confirmed THEN 'confirmed' ELSE 'pending_payment' END::registration_status,
          CASE WHEN p_confirmed THEN now() END);
$$;

CREATE FUNCTION pg_temp.prize(p_t uuid, p_category text, p_placement integer) RETURNS uuid
LANGUAGE sql AS $$
  SELECT p.id FROM tournament_prizes p
  JOIN tournament_prize_categories c ON c.id = p.category_id
  WHERE p.tournament_id = p_t AND c.name = p_category
    AND p.placement IS NOT DISTINCT FROM p_placement::smallint;
$$;

-- Runs a statement and returns the error it raised, or NULL if it didn't.
CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.record(p_t uuid, p_prize uuid, p_player uuid, p_by uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.error_of(format(
    'SELECT record_tournament_winner(%L, %L, %L, %L)', p_t, p_prize, p_player, p_by));
$$;

CREATE FUNCTION pg_temp.expect_error(p_label text, p_err text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(p_err, 'no error');
  END IF;
END $$;

CREATE FUNCTION pg_temp.expect_refusal(p_label text, p_err text, p_code text) RETURNS void
LANGUAGE sql AS $$
  SELECT pg_temp.expect_error(p_label, p_err, 'P0001 TOURNAMENT_WINNER_NOT_ALLOWED: ' || p_code || '%');
$$;

DO $$
DECLARE
  v_today      date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_org        uuid := test.organization('TP ORG');
  v_owner      uuid;
  v_member_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_member     uuid;
  v_outsider   uuid;
  v_p          uuid[];
  v_payment    bigint;
  v_t          uuid;   -- ended yesterday
  v_other      uuid;   -- ended yesterday, for cross-tournament ids
  v_today_end  uuid;   -- ends today
  v_future     uuid;   -- ends tomorrow
  v_draft      uuid;
  v_cancelled  uuid;
  v_cancelling uuid;
  v_last_day   uuid;   -- ended 2 days ago: still open
  v_final      uuid;   -- ended 3 days ago: final
  v_first      uuid;
  v_second     uuid;
  v_junior     uuid;
  v_id         uuid;
  v_count      integer;
  v_audit      audit_logs;
BEGIN
  v_owner    := test.account('tp-owner@test.local', 'O', 'T');
  v_member   := test.account('tp-member@test.local', 'M', 'T', v_member_auth);
  v_outsider := test.account('tp-outsider@test.local', 'X', 'T', v_outsider_auth);
  PERFORM test.account(format('tp-player-%s@test.local', i), 'P' || i, 'T')
  FROM generate_series(1, 4) i;
  SELECT array_agg(p.id ORDER BY u.email) INTO v_p
  FROM users u JOIN players p ON p.user_id = u.id
  WHERE u.email LIKE 'tp-player-%@test.local';

  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_member, id FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== F1: replace_tournament_prizes =====================================
  v_draft := pg_temp.make_tournament(v_org, v_owner, 'TP DRAFT', -1, 'draft');
  IF (SELECT array_agg(name ORDER BY sort_order) FROM tournament_prize_categories WHERE tournament_id = v_draft)
       IS DISTINCT FROM ARRAY['Open', 'Best Junior']::varchar[]
     OR (SELECT count(*) FROM tournament_prizes WHERE tournament_id = v_draft) <> 3
     OR (SELECT cash_cents FROM tournament_prizes WHERE id = pg_temp.prize(v_draft, 'Open', 1)) <> 30000
     OR (SELECT items FROM tournament_prizes WHERE id = pg_temp.prize(v_draft, 'Best Junior', NULL)) <> ARRAY['medal']::prize_item[]
     OR NOT declares_prizes(v_draft) THEN
    RAISE EXCEPTION 'F1 FAIL: the prizes were not stored as sent';
  END IF;

  v_count := replace_tournament_prizes(v_draft, v_owner, '[{"name": "Rapid", "prizes": [{"placement": 1, "cash_cents": 100}]}]');
  IF v_count <> 1 OR (SELECT count(*) FROM tournament_prize_categories WHERE tournament_id = v_draft) <> 1 THEN
    RAISE EXCEPTION 'F1 FAIL: a second call should replace every category and prize';
  END IF;
  PERFORM replace_tournament_prizes(v_draft, v_owner, '[]');
  IF declares_prizes(v_draft) THEN
    RAISE EXCEPTION 'F1 FAIL: an empty list should clear the prizes';
  END IF;

  PERFORM pg_temp.expect_error('F1 not an array',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner, '{}')), '22023 INVALID_PRIZES%');
  PERFORM pg_temp.expect_error('F1 no prizes array',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner, '[{"name": "Open"}]')), '22023 INVALID_PRIZES%');
  PERFORM pg_temp.expect_error('F1 empty category',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner, '[{"name": "Open", "prizes": []}]')), '22023 INVALID_PRIZES%');
  PERFORM pg_temp.expect_error('F1 repeated placement',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner,
      '[{"name": "Open", "prizes": [{"placement": 1, "cash_cents": 1}, {"placement": 1, "cash_cents": 2}]}]')), '23505%uq_tournament_prizes_placement%');
  PERFORM pg_temp.expect_error('F1 two specials in one category',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner,
      '[{"name": "Best", "prizes": [{"cash_cents": 1}, {"cash_cents": 2}]}]')), '23505%uq_tournament_prizes_placement%');
  PERFORM pg_temp.expect_error('F1 no value',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner,
      '[{"name": "Open", "prizes": [{"placement": 1}]}]')), '23514%chk_tournament_prizes_has_value%');
  PERFORM pg_temp.expect_error('F1 other without a description',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner,
      '[{"name": "Open", "prizes": [{"placement": 1, "items": ["other"]}]}]')), '23514%chk_tournament_prizes_other_described%');
  PERFORM pg_temp.expect_error('F1 outsider',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_outsider, '[]')), '42501%');
  PERFORM pg_temp.expect_error('F1 missing tournament',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', gen_random_uuid(), v_owner, '[]')), 'P0002%');
  PERFORM replace_tournament_prizes(v_draft, v_owner, pg_temp.prizes());
  RAISE NOTICE 'F1 PASS — prizes stored in order, replaced whole, and refused by the table''s own rules';

  PERFORM update_tournament(v_draft, v_owner, '{"rounds": 7}', p_prizes =>
    '[{"name": "Rapid", "prizes": [{"placement": 1, "cash_cents": 100}]}]');
  IF (SELECT rounds FROM tournaments WHERE id = v_draft) <> 7
     OR (SELECT count(*) FROM tournament_prizes WHERE tournament_id = v_draft) <> 1 THEN
    RAISE EXCEPTION 'U1 FAIL: the round count and the prizes should both be saved';
  END IF;
  PERFORM pg_temp.expect_error('U1 no value',
    pg_temp.error_of(format('SELECT update_tournament(%L, %L, %L, p_prizes => %L)', v_draft, v_owner,
      '{"rounds": 5}', '[{"name": "Open", "prizes": [{"placement": 1}]}]')), '23514%chk_tournament_prizes_has_value%');
  IF (SELECT rounds FROM tournaments WHERE id = v_draft) <> 7 THEN
    RAISE EXCEPTION 'U1 FAIL: refused prizes still saved the round count';
  END IF;
  PERFORM update_tournament(v_draft, v_owner, '{"rounds": 9}', p_prizes => pg_temp.prizes());
  RAISE NOTICE 'U1 PASS — prizes are saved with the rest of an edit, or nothing is';

  v_t          := pg_temp.make_tournament(v_org, v_owner, 'TP DONE',       -1, 'published');
  v_other      := pg_temp.make_tournament(v_org, v_owner, 'TP OTHER',      -1, 'published');
  v_today_end  := pg_temp.make_tournament(v_org, v_owner, 'TP TODAY',       0, 'published');
  v_future     := pg_temp.make_tournament(v_org, v_owner, 'TP FUTURE',      1, 'published');
  v_cancelled  := pg_temp.make_tournament(v_org, v_owner, 'TP CANCELLED',  -1, 'published');
  v_cancelling := pg_temp.make_tournament(v_org, v_owner, 'TP CANCELLING', -1, 'published');
  v_last_day   := pg_temp.make_tournament(v_org, v_owner, 'TP LAST DAY',   -2, 'published');
  v_final      := pg_temp.make_tournament(v_org, v_owner, 'TP FINAL',      -3, 'published');

  PERFORM pg_temp.register(v_p[1], v_t);
  PERFORM pg_temp.register(v_p[2], v_t);
  PERFORM pg_temp.register(v_p[3], v_t);
  PERFORM pg_temp.register(v_p[4], v_t, false);
  PERFORM pg_temp.register(v_p[1], t) FROM unnest(ARRAY[
    v_other, v_today_end, v_future, v_draft, v_cancelled, v_cancelling, v_last_day, v_final]) t;

  UPDATE tournaments SET status = 'cancelled' WHERE id = v_cancelled;
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_cancelling, v_owner, 'Venue flooded');

  v_first  := pg_temp.prize(v_t, 'Open', 1);
  v_second := pg_temp.prize(v_t, 'Open', 2);
  v_junior := pg_temp.prize(v_t, 'Best Junior', NULL);

  -- ===== R1: one winner per prize, one prize per player ====================
  IF record_tournament_winner(v_t, v_first, v_p[1], v_owner) <> v_first THEN
    RAISE EXCEPTION 'R1 FAIL: the prize id should come back';
  END IF;
  PERFORM record_tournament_winner(v_t, v_junior, v_p[3], v_owner);
  IF (SELECT winner FROM tournament_prizes WHERE id = v_first) <> v_p[1]
     OR (SELECT winner_entered_by FROM tournament_prizes WHERE id = v_first) <> v_owner
     OR (SELECT winner_entered_at FROM tournament_prizes WHERE id = v_first) IS NULL THEN
    RAISE EXCEPTION 'R1 FAIL: the winner, who entered it and when were not stored';
  END IF;
  PERFORM pg_temp.expect_error('R1 a second winner', pg_temp.record(v_t, v_first, v_p[2], v_owner), '23505%');
  PERFORM pg_temp.expect_error('R1 a second prize', pg_temp.record(v_t, v_second, v_p[1], v_owner), '23505%');
  RAISE NOTICE 'R1 PASS — one winner per prize and one prize per player';

  -- ===== R2: what is refused ===============================================
  PERFORM pg_temp.expect_refusal('R2 pending registration', pg_temp.record(v_t, v_second, v_p[4], v_owner), 'winner_not_registered');
  PERFORM pg_temp.expect_refusal('R2 not registered', pg_temp.record(v_t, v_second, test.player_of(v_outsider), v_owner), 'winner_not_registered');
  -- A charged-back player, until the dispute is won (#1121).
  WITH a AS (
    INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at, gateway_transaction_id)
    VALUES (v_t, v_owner, 10000, now() + interval '10 minutes', 'tp_purchase') RETURNING id
  ), p AS (
    INSERT INTO payments (checkout_attempt_id, registration_id, tournament_id, entry_fee_id, net_amount_cents, platform_fee_cents, gross_amount_cents)
    SELECT a.id, r.id, v_t, 1, 9300, 700, 10000
    FROM a, registrations r WHERE r.tournament_id = v_t AND r.player_id = v_p[2]
    RETURNING id
  )
  SELECT id INTO v_payment FROM p;
  UPDATE registrations SET status = 'pending_payment', confirmed_at = NULL, current_payment_id = v_payment
    WHERE tournament_id = v_t AND player_id = v_p[2];
  PERFORM settle_checkout_attempt((SELECT checkout_attempt_id FROM payments WHERE id = v_payment), true, 10000, 'visa');
  PERFORM record_chargeback('tp_cb', 'tp_purchase', 10000, NULL);
  PERFORM pg_temp.expect_refusal('R2 charged back', pg_temp.record(v_t, v_second, v_p[2], v_owner), 'winner_charged_back');
  IF EXISTS (SELECT 1 FROM tournaments_awaiting_winners(v_org) WHERE tournament_id = v_t) THEN
    RAISE EXCEPTION 'R2 FAIL: no winner is missing when only a charged-back player has no prize';
  END IF;
  PERFORM record_chargeback_reversal('tp_cb', 'tp_purchase');
  IF EXISTS (SELECT 1 FROM charged_back_registrations(ARRAY[v_t])) THEN
    RAISE EXCEPTION 'R2 FAIL: a dispute won should make the player eligible again';
  END IF;
  IF (SELECT winners_missing FROM tournaments_awaiting_winners(v_org) WHERE tournament_id = v_t) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'R2 FAIL: the player who can win again is a winner still to enter';
  END IF;
  PERFORM pg_temp.expect_refusal('R2 future', pg_temp.record(v_future, pg_temp.prize(v_future, 'Open', 2), v_p[1], v_owner), 'tournament_not_finished');
  PERFORM pg_temp.expect_refusal('R2 draft', pg_temp.record(v_draft, pg_temp.prize(v_draft, 'Open', 2), v_p[1], v_owner), 'tournament_not_published');
  PERFORM pg_temp.expect_refusal('R2 cancelled', pg_temp.record(v_cancelled, pg_temp.prize(v_cancelled, 'Open', 2), v_p[1], v_owner), 'tournament_cancelled');
  PERFORM pg_temp.expect_refusal('R2 cancelling', pg_temp.record(v_cancelling, pg_temp.prize(v_cancelling, 'Open', 2), v_p[1], v_owner), 'cancellation_pending');
  PERFORM pg_temp.expect_refusal('R2 final', pg_temp.record(v_final, pg_temp.prize(v_final, 'Open', 2), v_p[1], v_owner), 'results_final');
  PERFORM pg_temp.expect_error('R2 missing tournament', pg_temp.record(gen_random_uuid(), v_second, v_p[2], v_owner), 'P0002%');
  PERFORM pg_temp.expect_error('R2 another tournament''s prize', pg_temp.record(v_t, pg_temp.prize(v_other, 'Open', 2), v_p[2], v_owner), 'P0002%');
  PERFORM pg_temp.expect_error('R2 outsider', pg_temp.record(v_t, v_second, v_p[2], v_outsider), '42501%');
  RAISE NOTICE 'R2 PASS — unpublished, cancelled, cancelling, unfinished, final, unknown prizes, unregistered players and outsiders are refused';

  -- ===== R3: the window's boundaries =======================================
  IF results_final_on(DATE '2026-12-10') <> DATE '2026-12-13' THEN
    RAISE EXCEPTION 'R3 FAIL: results should be final from the 3rd day after the last day of play';
  END IF;
  PERFORM record_tournament_winner(v_today_end, pg_temp.prize(v_today_end, 'Open', 2), v_p[1], v_owner);
  PERFORM record_tournament_winner(v_last_day, pg_temp.prize(v_last_day, 'Open', 2), v_p[1], v_owner);
  RAISE NOTICE 'R3 PASS — open from the last day of play to the 2nd day after it';

  -- ===== F2: prizes freeze once a winner is recorded =======================
  PERFORM pg_temp.expect_error('F2 frozen',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_t, v_owner, pg_temp.prizes())), 'P0001 PRIZES_FROZEN%');
  RAISE NOTICE 'F2 PASS — a tournament with a recorded winner keeps its prizes';

  -- ===== F3: after a payment prizes only grow ==============================
  WITH a AS (
    INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at, gateway_transaction_id)
    VALUES (v_future, v_owner, 10000, now() + interval '10 minutes', 'tp_f3') RETURNING id
  ), p AS (
    INSERT INTO payments (checkout_attempt_id, registration_id, tournament_id, entry_fee_id, net_amount_cents, platform_fee_cents, gross_amount_cents)
    SELECT a.id, r.id, v_future, 1, 9300, 700, 10000
    FROM a, registrations r WHERE r.tournament_id = v_future AND r.player_id = v_p[1]
    RETURNING id
  )
  SELECT id INTO v_payment FROM p;
  UPDATE registrations SET status = 'pending_payment', confirmed_at = NULL, current_payment_id = v_payment
    WHERE tournament_id = v_future AND player_id = v_p[1];
  PERFORM settle_checkout_attempt((SELECT checkout_attempt_id FROM payments WHERE id = v_payment), true, 10000, 'visa');

  PERFORM pg_temp.expect_error('F3 ' || label,
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_future, v_owner, prizes)), 'P0001 PRIZES_REDUCED%')
  FROM (VALUES
    ('none left',   '[]'::jsonb),
    ('less cash',   jsonb_set(pg_temp.prizes(), '{0,prizes,0,cash_cents}', '29999')),
    ('lost item',   jsonb_set(pg_temp.prizes(), '{0,prizes,1,items}', '["medal"]')),
    ('lost place',  pg_temp.prizes() #- '{0,prizes,1}'),
    ('renamed',     jsonb_set(pg_temp.prizes(), '{0,name}', '"Main"')),
    ('lost special', pg_temp.prizes() - 1)
  ) AS v(label, prizes);
  PERFORM replace_tournament_prizes(v_future, v_owner, '[
    {"name": "Open", "prizes": [
      {"placement": 1, "cash_cents": 40000, "items": ["trophy"]},
      {"placement": 2, "items": ["trophy", "medal"], "cash_cents": 5000},
      {"placement": 3, "items": ["medal"]}]},
    {"name": "U12", "prizes": [{"placement": 1, "cash_cents": 1000}]},
    {"name": "Best Junior", "prizes": [{"items": ["medal", "other"], "description": "Chess clock"}]}
  ]');
  PERFORM pg_temp.expect_error('F3 the raise is the new floor',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_future, v_owner, pg_temp.prizes())), 'P0001 PRIZES_REDUCED%');
  RAISE NOTICE 'F3 PASS — after a payment prizes can be added to, not taken from';

  -- ===== X1: corrections ===================================================
  PERFORM pg_temp.expect_error('X1 another tournament',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L, %L)', v_other, v_junior, v_owner)), 'P0002%');
  PERFORM remove_tournament_winner(v_t, v_junior, v_owner);
  IF (SELECT winner FROM tournament_prizes WHERE id = v_junior) IS NOT NULL
     OR (SELECT winner_entered_by FROM tournament_prizes WHERE id = v_junior) IS NOT NULL THEN
    RAISE EXCEPTION 'X1 FAIL: the winner was not removed';
  END IF;
  PERFORM pg_temp.expect_error('X1 removing twice',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L, %L)', v_t, v_junior, v_owner)), 'P0002%');
  PERFORM record_tournament_winner(v_t, v_junior, v_p[2], v_owner);
  PERFORM pg_temp.expect_error('X1 outsider',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L, %L)', v_t, v_junior, v_outsider)), '42501%');

  -- The last open day still allows a correction; a day later it is final. The
  -- final tournament's winner is written directly, as the function would
  -- refuse it.
  PERFORM remove_tournament_winner(v_last_day, pg_temp.prize(v_last_day, 'Open', 2), v_owner);
  v_id := pg_temp.prize(v_final, 'Open', 2);
  UPDATE tournament_prizes SET winner = v_p[1], winner_entered_at = now() WHERE id = v_id;
  PERFORM pg_temp.expect_refusal('X1 final removal',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L, %L)', v_final, v_id, v_owner)), 'results_final');
  RAISE NOTICE 'X1 PASS — a winner is removed and re-entered until the results are final';

  -- ===== A1: the audit trail ===============================================
  SELECT * INTO v_audit FROM audit_logs
  WHERE table_name = 'tournament_prizes' AND record_id = v_junior::text AND action = 'UPDATE'
    AND old_data ->> 'winner' = v_p[3]::text AND new_data ->> 'winner' IS NULL;
  IF NOT FOUND OR v_audit.organization_id IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'A1 FAIL: the removal was not audited against the organization';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'tournament_prizes' AND record_id = v_first::text AND action = 'UPDATE'
      AND new_data ->> 'winner' = v_p[1]::text AND organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'A1 FAIL: the entry was not audited against the organization';
  END IF;
  RAISE NOTICE 'A1 PASS — entries and removals are audited under the organization';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_prizes WHERE tournament_id IN (v_t, v_draft)) <> 6 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an org member should see the prizes of its draft and published tournaments';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_count FROM public_tournament_winners(v_t);
  IF v_count <> 2 OR EXISTS (SELECT 1 FROM tournament_prizes WHERE tournament_id = v_draft) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider should see a published tournament''s winners (saw %) and no draft''s prizes', v_count;
  END IF;

  PERFORM pg_temp.expect_error('S1 client update',
    pg_temp.error_of(format('UPDATE tournament_prizes SET winner = %L WHERE id = %L', test.player_of(v_outsider), v_second)), '42501%');
  PERFORM pg_temp.expect_error('S1 client record',
    pg_temp.error_of(format('SELECT record_tournament_winner(%L, %L, %L, %L)', v_t, v_second, v_p[2], v_owner)), '42501%');
  PERFORM pg_temp.expect_error('S1 client remove',
    pg_temp.error_of(format('SELECT remove_tournament_winner(%L, %L, %L)', v_t, v_first, v_owner)), '42501%');
  PERFORM pg_temp.expect_error('S1 client replace',
    pg_temp.error_of(format('SELECT replace_tournament_prizes(%L, %L, %L)', v_draft, v_owner, '[]')), '42501%');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — prizes show with their tournament; clients write nothing';

  -- ===== D1: a winner deletes their account ================================
  IF (SELECT winner_entered_by FROM tournament_prizes WHERE id = v_first AND winner = v_p[1]) IS NULL THEN
    RAISE EXCEPTION 'D1 SETUP: expected a winner entered by staff';
  END IF;
  DELETE FROM auth.users WHERE id = (SELECT user_id FROM players WHERE id = v_p[1]);
  IF NOT EXISTS (
    SELECT 1 FROM tournament_prizes
    WHERE id = v_first AND winner IS NULL AND winner_entered_by IS NULL AND winner_entered_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'D1 FAIL: the prize should stay, with no winner or who entered it, and still say when';
  END IF;
  RAISE NOTICE 'D1 PASS — a winner''s account can be deleted; the prize stays';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
