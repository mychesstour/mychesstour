-- =============================================================================
-- DB regression test for registrations (#1110):
--   R1  the CHECKs: a cancelled registration needs a reason and a cancel time,
--       and only a cancelled one has a reason; confirmed and withdrawn need a
--       confirm time, nothing before created_at; one registration per player
--       per tournament; the fee row must be the tournament's own
--   R2  a new registration is pending_payment, created now, with a random id
--   R3  the capacity trigger refuses a registration past max_participants
--   R4  a withdrawn registration can't be revived or re-pointed at a payment
--   V1  active_registrations lists confirmed registrations in tournaments that
--       aren't cancelled, and nothing else
--   F1  get_participant_counts counts confirmed registrations only
--   A1  registrations are audited under the organization
--   S1  RLS: the player sees their own, org staff with registration.read see
--       their tournament's, an outsider sees none, and clients write nothing;
--       the view follows the caller's RLS
-- revoke_dependent is covered by dependents.sql; tournaments_awaiting_winners
-- by winner_entry_reminders.sql.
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

-- An insert of a registration with the given status columns, for the CHECK cases.
CREATE FUNCTION pg_temp.insert_sql(p_t uuid, p_player uuid, p_columns text, p_values text) RETURNS text
LANGUAGE sql AS $$
  SELECT format(
    'INSERT INTO registrations (tournament_id, player_id, entry_fee_id%s) VALUES (%L, %L, 1%s)',
    p_columns, p_t, p_player, p_values);
$$;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_max integer) RETURNS uuid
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
    'classical', 9, 'swiss', 90, 30, p_max,
    'published', 'rg-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
  VALUES (v_t, 1, 'standard', 10000);
  RETURN v_t;
END $$;

DO $$
DECLARE
  v_org           uuid := test.organization('RG ORG');
  v_owner         uuid;
  v_member_auth   uuid := gen_random_uuid();
  v_outsider_auth uuid := gen_random_uuid();
  v_player_auth   uuid := gen_random_uuid();
  v_t             uuid;
  v_small         uuid;
  v_gone          uuid;
  v_p1            uuid;
  v_p2            uuid;
  v_p3            uuid;
  v_p4            uuid;
  v_me            uuid;
  v_row           registrations;
  v_withdrawn     uuid;
  v_count         bigint;
BEGIN
  v_owner := test.account('rg-owner@test.local');
  PERFORM test.account('rg-member@test.local', 'M', 'R', v_member_auth);
  PERFORM test.account('rg-outsider@test.local', 'X', 'R', v_outsider_auth);
  PERFORM test.account('rg-player@test.local', 'P', 'R', v_player_auth);
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization';
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_member_auth, id FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  v_t := pg_temp.tournament(v_org, 'RG OPEN', 100);
  v_small := pg_temp.tournament(v_org, 'RG SMALL', 1);
  v_gone := pg_temp.tournament(v_org, 'RG GONE', 100);

  v_me := test.player_of(v_player_auth);
  v_p1 := test.dependent('One', 'RG');
  v_p2 := test.dependent('Two', 'RG');
  v_p3 := test.dependent('Three', 'RG');
  v_p4 := test.dependent('Four', 'RG');

  -- ===== R2: a new registration ============================================
  EXECUTE pg_temp.insert_sql(v_t, v_p1, '', '') || ' RETURNING *' INTO v_row;
  IF v_row.status <> 'pending_payment' OR v_row.created_at <> now()
     OR v_row.cancelled_at IS NOT NULL OR v_row.cancellation_reason IS NOT NULL THEN
    RAISE EXCEPTION 'R2 FAIL: a new registration should be pending_payment, created now, not cancelled';
  END IF;
  RAISE NOTICE 'R2 PASS — a new registration is pending_payment, created now';

  -- ===== R1: the CHECKs ====================================================
  PERFORM pg_temp.expect_error('R1 second registration',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p1, '', '')), '23505%uq_registrations_player_tournament%');
  PERFORM pg_temp.expect_error('R1 cancelled without a reason',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status, cancelled_at', ', ''cancelled'', now()')),
    '23514%chk_registrations_cancellation_reason%');
  PERFORM pg_temp.expect_error('R1 cancelled without a cancel time',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status, cancellation_reason', ', ''cancelled'', ''payment_failed''')),
    '23514%chk_registrations_cancelled_fields_consistent%');
  PERFORM pg_temp.expect_error('R1 a reason on a confirmed registration',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status, confirmed_at, cancellation_reason', ', ''confirmed'', now(), ''payment_failed''')),
    '23514%chk_registrations_cancellation_reason%');
  PERFORM pg_temp.expect_error('R1 confirmed without a confirm time',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status', ', ''confirmed''')),
    '23514%chk_registrations_confirmed_shape%');
  PERFORM pg_temp.expect_error('R1 withdrawn without a confirm time',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status, cancelled_at', ', ''withdrawn'', now()')),
    '23514%chk_registrations_confirmed_shape%');
  PERFORM pg_temp.expect_error('R1 confirmed before created',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status, confirmed_at', ', ''confirmed'', now() - interval ''1 hour''')),
    '23514%chk_registrations_confirmed_at%');
  PERFORM pg_temp.expect_error('R1 a bad reason',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p2, ', status, cancelled_at, cancellation_reason', ', ''cancelled'', now(), ''changed_mind''')),
    '22P02%');
  PERFORM pg_temp.expect_error('R1 another tournament''s fee',
    pg_temp.error_of(replace(pg_temp.insert_sql(v_t, v_p2, '', ''), ', 1)', ', 2)')),
    '23503%registrations_tournament_id_entry_fee_id_fkey%');
  RAISE NOTICE 'R1 PASS — reasons, cancel and confirm times, one per player, the tournament''s own fee';

  -- ===== R3: capacity ======================================================
  EXECUTE pg_temp.insert_sql(v_small, v_p1, ', status, confirmed_at', ', ''confirmed'', now()');
  PERFORM pg_temp.expect_error('R3 past capacity',
    pg_temp.error_of(pg_temp.insert_sql(v_small, v_p2, '', '')), 'P0001%Tournament is full%');
  RAISE NOTICE 'R3 PASS — the capacity trigger refuses a registration past max_participants';

  -- ===== R4: a withdrawn registration stays withdrawn ======================
  EXECUTE pg_temp.insert_sql(v_t, v_p3, ', status, confirmed_at, cancelled_at', ', ''withdrawn'', now(), now()')
    || ' RETURNING id' INTO v_withdrawn;
  PERFORM pg_temp.expect_error('R4 revive',
    pg_temp.error_of(format(
      'UPDATE registrations SET status = ''confirmed'', cancelled_at = NULL WHERE id = %L', v_withdrawn)),
    'P0001%ALREADY_REGISTERED%');
  RAISE NOTICE 'R4 PASS — a withdrawn registration can''t be revived';

  -- ===== V1 / F1: who will play ============================================
  EXECUTE pg_temp.insert_sql(v_t, v_p2, ', status, confirmed_at', ', ''confirmed'', now()');
  EXECUTE pg_temp.insert_sql(v_t, v_p4, ', status, cancelled_at, cancellation_reason', ', ''cancelled'', now(), ''payment_expired''');
  EXECUTE pg_temp.insert_sql(v_t, v_me, ', status, confirmed_at', ', ''confirmed'', now()');
  EXECUTE pg_temp.insert_sql(v_gone, v_p1, ', status, confirmed_at', ', ''confirmed'', now()');
  UPDATE tournaments SET status = 'cancelled' WHERE id = v_gone;

  IF (SELECT array_agg(player_id ORDER BY player_id) FROM active_registrations
       WHERE tournament_id IN (v_t, v_gone))
     IS DISTINCT FROM (SELECT array_agg(p ORDER BY p) FROM unnest(ARRAY[v_p2, v_me]) p) THEN
    RAISE EXCEPTION 'V1 FAIL: only confirmed registrations in live tournaments should be active';
  END IF;
  RAISE NOTICE 'V1 PASS — active_registrations: confirmed, tournament not cancelled';

  SELECT count INTO v_count FROM get_participant_counts(ARRAY[v_t]);
  IF v_count IS DISTINCT FROM 2::bigint THEN
    RAISE EXCEPTION 'F1 FAIL: expected 2 confirmed participants, got %', v_count;
  END IF;
  RAISE NOTICE 'F1 PASS — get_participant_counts counts confirmed registrations only';

  -- ===== A1: the audit trail ===============================================
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
    WHERE table_name = 'registrations' AND record_id = v_row.id::text
      AND action = 'INSERT' AND organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'A1 FAIL: a registration should be audited under the organization';
  END IF;
  RAISE NOTICE 'A1 PASS — registrations are audited under the organization';

  -- ===== S1: RLS ===========================================================
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_player_auth, 'role', 'authenticated')::text, true);
  IF (SELECT array_agg(player_id) FROM registrations) IS DISTINCT FROM ARRAY[v_me]
     OR (SELECT count(*) FROM active_registrations) <> 1 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: a player should see only their own registration, in the view too';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_member_auth, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM registrations WHERE tournament_id = v_t) <> 5 THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: org staff should see all five of their tournament''s registrations';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_outsider_auth, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM registrations) OR EXISTS (SELECT 1 FROM active_registrations) THEN
    RESET ROLE;
    RAISE EXCEPTION 'S1 FAIL: an outsider should see no registrations';
  END IF;
  PERFORM pg_temp.expect_error('S1 client insert',
    pg_temp.error_of(pg_temp.insert_sql(v_t, v_p4, '', '')), '42501%');

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'S1 PASS — players see their own, org staff their tournament''s, outsiders none, clients write nothing';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
