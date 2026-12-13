-- =============================================================================
-- DB regression test for winner reminders (#832):
--   * declares_prizes
--   * tournaments_awaiting_winners: which tournaments wait for winners (from
--     the last day of play, inside the 30-day window, published, with prizes
--     and a confirmed player, no cancellation under review, no result and no
--     live prize award), and the organization filter
--   * claim_winner_reminders: the first reminder from the day after the last
--     day of play, the second after p_second_after_days, then none; a rerun
--     claims nothing
--   * no client access to the table or the functions
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_tournament(
  p_org uuid, p_name text, p_end_offset integer, p_status text, p_prizes jsonb
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_t     uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    v_today + p_end_offset - 1, v_today + p_end_offset,
    (v_today + p_end_offset - 1)::timestamptz - interval '1 day',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    p_prizes, 100, p_status::tournament_status, CASE WHEN (p_status::tournament_status)::text <> 'draft' THEN 't-' || gen_random_uuid() END, CASE WHEN (p_status::tournament_status)::text <> 'draft' THEN ((v_today + p_end_offset - 1)::timestamptz - interval '1 day') - interval '1 day' END, CASE WHEN (p_status::tournament_status)::text <> 'draft' THEN ((v_today + p_end_offset - 1)::timestamptz - interval '1 day') END
  ) RETURNING id INTO v_t;
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.register_paid(p_player uuid, p_t uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb;
BEGIN
  v_res := create_registration_with_payment(p_player, p_t, 'standard', 10000);
  PERFORM settle_registration_payment((v_res->>'payment_id')::uuid, true, 10000);
END $$;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

DO $$
DECLARE
  c_prizes     constant jsonb := '{"categories": [{"name": "Open", "entries": [{"place": "1st", "amount_cents": 0}]}]}';
  v_owner_role integer;
  v_org        uuid;
  v_other_org  uuid;
  v_owner      uuid;
  v_player     uuid;
  v_auth       uuid := gen_random_uuid();
  v_due        uuid;  -- ended yesterday, waiting
  v_today_end  uuid;  -- ends today: on the dashboard, not reminded yet
  v_won        uuid;  -- has a result
  v_awarded    uuid;  -- has a live prize award
  v_withdrawn  uuid;  -- its only award was withdrawn: still waiting
  v_no_prizes  uuid;
  v_no_players uuid;
  v_final      uuid;  -- ended 31 days ago
  v_cancelling uuid;
  v_draft      uuid;
  v_other      uuid;  -- another organization's, waiting
  v_ids        uuid[];
  v_count      integer;
  v_err        text;
  v_row        record;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO users (email, first_name, last_name) VALUES ('wr-owner@test.local', 'O', 'T') RETURNING id INTO v_owner;
  INSERT INTO users (auth_user_id, email, first_name, last_name)
    VALUES (v_auth, 'wr-player@test.local', 'P', 'T') RETURNING id INTO v_player;

  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('WR ORG', 'wr-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now())
    RETURNING id INTO v_org;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('WR OTHER', 'wr-other@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now())
    RETURNING id INTO v_other_org;
  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES (v_org, v_owner, v_owner_role);

  v_due        := pg_temp.make_tournament(v_org, 'WR DUE',        -1,  'published', c_prizes);
  v_today_end  := pg_temp.make_tournament(v_org, 'WR TODAY',      0,   'published', c_prizes);
  v_won        := pg_temp.make_tournament(v_org, 'WR WON',        -1,  'published', c_prizes);
  v_awarded    := pg_temp.make_tournament(v_org, 'WR AWARDED',    -1,  'published', c_prizes);
  v_withdrawn  := pg_temp.make_tournament(v_org, 'WR WITHDRAWN',  -1,  'published', c_prizes);
  v_no_prizes  := pg_temp.make_tournament(v_org, 'WR NO PRIZES',  -1,  'published', '{"categories": [{"name": "Open", "entries": []}]}');
  v_no_players := pg_temp.make_tournament(v_org, 'WR NO PLAYERS', -1,  'published', c_prizes);
  v_final      := pg_temp.make_tournament(v_org, 'WR FINAL',      -31, 'published', c_prizes);
  v_cancelling := pg_temp.make_tournament(v_org, 'WR CANCELLING', -1,  'published', c_prizes);
  v_draft      := pg_temp.make_tournament(v_org, 'WR DRAFT',      -1,  'draft',     c_prizes);
  v_other      := pg_temp.make_tournament(v_other_org, 'WR OTHER', -2, 'published', c_prizes);

  PERFORM pg_temp.register_paid(v_player, t)
    FROM unnest(ARRAY[v_due, v_today_end, v_won, v_awarded, v_withdrawn, v_no_prizes,
                      v_final, v_cancelling, v_other]) t;

  PERFORM record_tournament_winner(v_won, 'Open', '1st', v_player, v_owner);
  INSERT INTO prize_awards (tournament_id, organization_id, user_id, category, place, amount_cents)
    VALUES (v_awarded, v_org, v_player, 'Open', '1st', 100);
  INSERT INTO prize_awards (tournament_id, organization_id, user_id, category, place, amount_cents,
                            approval, withdrawn_at, withdrawn_by)
    VALUES (v_withdrawn, v_org, v_player, 'Open', '1st', 100, 'rejected', now(), v_owner);
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_cancelling, v_owner, 'Venue flooded');

  -- ===== D1: declares_prizes ===============================================
  IF NOT declares_prizes(c_prizes)
     OR NOT declares_prizes('{"special": [{"name": "Best Junior"}]}')
     OR declares_prizes('{"categories": [{"name": "Open", "entries": [{"place": " "}]}]}')
     OR declares_prizes('{"categories": [{"name": "", "entries": [{"place": "1st"}]}]}')
     OR declares_prizes('{"special": [{"name": "  "}]}')
     OR declares_prizes('{}')
     OR declares_prizes(NULL) THEN
    RAISE EXCEPTION 'D1 FAIL: declares_prizes matched wrongly';
  END IF;
  RAISE NOTICE 'D1 PASS — a named place or special prize counts as declared';

  -- ===== L1: tournaments_awaiting_winners ==================================
  SELECT array_agg(tournament_id ORDER BY name) INTO v_ids FROM tournaments_awaiting_winners(v_org);
  IF v_ids IS DISTINCT FROM ARRAY[v_due, v_today_end, v_withdrawn] THEN
    RAISE EXCEPTION 'L1 FAIL: the organization''s waiting tournaments were %', v_ids;
  END IF;
  SELECT count(*) INTO v_count FROM tournaments_awaiting_winners(NULL) WHERE tournament_id = v_other;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'L1 FAIL: a NULL organization must list every organization';
  END IF;
  SELECT * INTO v_row FROM tournaments_awaiting_winners(v_org) WHERE tournament_id = v_due;
  IF v_row.distribution <> 'organizer' OR v_row.organization_id <> v_org OR v_row.name <> 'WR DUE' THEN
    RAISE EXCEPTION 'L1 FAIL: row was %', row_to_json(v_row);
  END IF;
  RAISE NOTICE 'L1 PASS — only published, prized, played, open and unrecorded tournaments wait';

  -- ===== C1: the first reminder ============================================
  SELECT array_agg(tournament_id ORDER BY name) INTO v_ids
    FROM claim_winner_reminders(7) WHERE organization_id = v_org AND stage = 'first';
  IF v_ids IS DISTINCT FROM ARRAY[v_due, v_withdrawn] THEN
    RAISE EXCEPTION 'C1 FAIL: first reminders went to %', v_ids;
  END IF;
  SELECT count(*) INTO v_count FROM claim_winner_reminders(7);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'C1 FAIL: a rerun claimed % reminders', v_count;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM winner_reminders WHERE tournament_id = v_other AND stage = 'first') THEN
    RAISE EXCEPTION 'C1 FAIL: the other organization''s tournament was not reminded';
  END IF;
  RAISE NOTICE 'C1 PASS — first reminders from the day after the last day of play, once';

  -- ===== C2: the second reminder, then none ================================
  UPDATE winner_reminders SET sent_at = now() - interval '6 days' WHERE tournament_id = v_due;
  UPDATE winner_reminders SET sent_at = now() - interval '7 days' WHERE tournament_id = v_withdrawn;
  SELECT array_agg(tournament_id) INTO v_ids FROM claim_winner_reminders(7) WHERE stage = 'second';
  IF v_ids IS DISTINCT FROM ARRAY[v_withdrawn] THEN
    RAISE EXCEPTION 'C2 FAIL: second reminders went to %', v_ids;
  END IF;
  UPDATE winner_reminders SET sent_at = now() - interval '30 days' WHERE tournament_id IN (v_due, v_withdrawn);
  SELECT array_agg(tournament_id) INTO v_ids FROM claim_winner_reminders(7);
  IF v_ids IS DISTINCT FROM ARRAY[v_due] THEN
    RAISE EXCEPTION 'C2 FAIL: after the second, reminders went to %', v_ids;
  END IF;
  SELECT count(*) INTO v_count FROM claim_winner_reminders(7);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'C2 FAIL: a third reminder was claimed';
  END IF;

  -- Entering a winner stops a reminder that is due.
  DELETE FROM winner_reminders WHERE tournament_id = v_withdrawn AND stage = 'second';
  PERFORM record_tournament_winner(v_withdrawn, 'Open', '1st', v_player, v_owner);
  SELECT count(*) INTO v_count FROM claim_winner_reminders(7);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'C2 FAIL: a tournament with winners was reminded';
  END IF;

  v_err := pg_temp.error_of('SELECT * FROM claim_winner_reminders(0)');
  IF v_err IS NULL OR v_err NOT LIKE '22023%' THEN
    RAISE EXCEPTION 'C2 FAIL: a zero-day gap gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'C2 PASS — the second reminder after 7 days, then none; winners stop them';

  -- ===== S1: no client access ==============================================
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_err := pg_temp.error_of('SELECT count(*) FROM winner_reminders');
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a client read winner_reminders (%)', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.error_of(format('SELECT * FROM tournaments_awaiting_winners(%L)', v_org));
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a client listed waiting tournaments (%)', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.error_of('SELECT * FROM claim_winner_reminders(7)');
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a client claimed reminders (%)', COALESCE(v_err, 'no error');
  END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — clients can neither read the reminders nor call the functions';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
