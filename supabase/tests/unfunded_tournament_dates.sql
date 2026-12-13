-- =============================================================================
-- Tournaments whose dates pass while still awaiting prize funding (#612,
-- 20261213090000_unfunded_tournament_dates.sql):
--   U1  release_funded_tournament won't list a tournament whose first day has
--       begun at the venue, even fully funded; settle_prize_funding pays it
--       but leaves it unlisted
--   U2  before the start it still lists as before
--   U3  claim_funding_reminder claims once, and only while awaiting funding
--   U4  cancel_unfunded_tournament: refused before the start and for a
--       published tournament; cancels at the start, closes a pending
--       cancellation request, and reconcile then withdraws the open links;
--       the money paid in becomes returnable (#610)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_tournament(p_org uuid, p_name text, p_start date, p_status tournament_status)
RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address, timezone,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, prizes, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
    p_start, p_start + 1, p_start::timestamptz - interval '1 day',
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 10000}}',
    jsonb_build_object(
      'categories', jsonb_build_array(jsonb_build_object(
        'name', 'Open',
        'funding', jsonb_build_object('source', 'sponsor', 'funder_name', 'Acme'),
        'entries', jsonb_build_array(jsonb_build_object('place', '1st', 'amount_cents', 30000))
      )),
      'special', '[]'::jsonb,
      'distribution', 'platform'
    ),
    100, p_status, CASE WHEN (p_status)::text <> 'draft' THEN 't-' || gen_random_uuid() END, CASE WHEN (p_status)::text <> 'draft' THEN (p_start::timestamptz - interval '1 day') - interval '1 day' END, CASE WHEN (p_status)::text <> 'draft' THEN (p_start::timestamptz - interval '1 day') END
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.request(p_t uuid, p_amount integer) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_purchase_id)
    VALUES (p_t, 'Acme', 'acme@sponsor.test', p_amount, 'utd_' || gen_random_uuid())
    RETURNING id;
$$;

CREATE FUNCTION pg_temp.status_of(p_t uuid) RETURNS tournament_status
LANGUAGE sql AS $$ SELECT status FROM tournaments WHERE id = p_t; $$;

DO $$
DECLARE
  v_org     uuid;
  v_user    uuid;
  v_t       uuid;
  v_f       uuid;
  v_res     jsonb;
  v_req     uuid;
  v_req_row tournament_cancellation_requests;
BEGIN
  INSERT INTO users (email, first_name, last_name) VALUES ('utd-user@test.local', 'U', 'T') RETURNING id INTO v_user;
  INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
    VALUES ('UTD ORG', 'utd-org@test.local', 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now())
    RETURNING id INTO v_org;

  -- ===== U1: started at the venue, never listed ==============================
  v_t := pg_temp.make_tournament(v_org, 'UTD STARTED', (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date, 'pending_funding');
  IF tournament_start_instant(v_t) <> ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur') THEN
    RAISE EXCEPTION 'U1 FAIL: tournament_start_instant is the start of the venue''s start date';
  END IF;
  v_f := pg_temp.request(v_t, 30000);
  v_res := settle_prize_funding(v_f, true, 30000);
  IF NOT (v_res->>'newly_paid')::boolean OR (v_res->>'went_live')::boolean THEN
    RAISE EXCEPTION 'U1 FAIL: a late payment is booked but lists nothing, got %', v_res;
  END IF;
  IF pg_temp.status_of(v_t) <> 'pending_funding' OR release_funded_tournament(v_t) THEN
    RAISE EXCEPTION 'U1 FAIL: a started tournament stays unlisted';
  END IF;

  -- ===== U2: before the start it still lists =================================
  v_t := pg_temp.make_tournament(v_org, 'UTD FUTURE', current_date + 20, 'pending_funding');
  v_f := pg_temp.request(v_t, 30000);
  v_res := settle_prize_funding(v_f, true, 30000);
  IF NOT (v_res->>'went_live')::boolean OR pg_temp.status_of(v_t) <> 'published' THEN
    RAISE EXCEPTION 'U2 FAIL: a funded tournament before its start lists, got %', v_res;
  END IF;

  -- ===== U3: the reminder claims once =======================================
  v_t := pg_temp.make_tournament(v_org, 'UTD REMIND', current_date + 5, 'pending_funding');
  IF NOT claim_funding_reminder(v_t) THEN
    RAISE EXCEPTION 'U3 FAIL: the first claim succeeds';
  END IF;
  IF claim_funding_reminder(v_t) THEN
    RAISE EXCEPTION 'U3 FAIL: the second claim is refused';
  END IF;
  IF (SELECT funding_reminder_sent_at FROM tournaments WHERE id = v_t) IS NULL THEN
    RAISE EXCEPTION 'U3 FAIL: the claim stamps funding_reminder_sent_at';
  END IF;
  v_t := pg_temp.make_tournament(v_org, 'UTD REMIND PUBLISHED', current_date + 5, 'published');
  IF claim_funding_reminder(v_t) THEN
    RAISE EXCEPTION 'U3 FAIL: a listed tournament needs no reminder';
  END IF;

  -- ===== U4: auto-cancel at the start ========================================
  v_t := pg_temp.make_tournament(v_org, 'UTD NOT YET', current_date + 3, 'pending_funding');
  IF cancel_unfunded_tournament(v_t) OR pg_temp.status_of(v_t) <> 'pending_funding' THEN
    RAISE EXCEPTION 'U4 FAIL: refused before the start';
  END IF;
  v_t := pg_temp.make_tournament(v_org, 'UTD LISTED', (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date, 'published');
  IF cancel_unfunded_tournament(v_t) OR pg_temp.status_of(v_t) <> 'published' THEN
    RAISE EXCEPTION 'U4 FAIL: a listed tournament is never auto-cancelled';
  END IF;

  v_t := pg_temp.make_tournament(v_org, 'UTD CANCEL', (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date, 'pending_funding');
  v_f := pg_temp.request(v_t, 10000);
  PERFORM settle_prize_funding(v_f, true, 10000);
  INSERT INTO prize_funder_contacts (tournament_id, funder_name, funder_email)
    VALUES (v_t, 'Acme', 'acme@sponsor.test');
  PERFORM reconcile_prize_funding_requests(v_t);
  IF NOT EXISTS (
    SELECT 1 FROM prize_fundings WHERE tournament_id = v_t AND status = 'pending' AND cancelled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'U4 FAIL: setup asks Acme for the rest';
  END IF;
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
    VALUES (v_t, v_user, 'Sponsor pulled out') RETURNING id INTO v_req;

  IF NOT cancel_unfunded_tournament(v_t) OR pg_temp.status_of(v_t) <> 'cancelled' THEN
    RAISE EXCEPTION 'U4 FAIL: cancelled at the start';
  END IF;
  IF cancel_unfunded_tournament(v_t) THEN
    RAISE EXCEPTION 'U4 FAIL: a second call cancels nothing';
  END IF;
  SELECT * INTO v_req_row FROM tournament_cancellation_requests WHERE id = v_req;
  IF v_req_row.status <> 'approved' OR v_req_row.reviewed_by IS NOT NULL OR v_req_row.reviewed_at IS NULL THEN
    RAISE EXCEPTION 'U4 FAIL: the pending request is closed as approved, with no reviewer';
  END IF;

  v_res := reconcile_prize_funding_requests(v_t);
  IF jsonb_array_length(v_res->'cancelled') <> 1 OR jsonb_array_length(v_res->'created') <> 0 THEN
    RAISE EXCEPTION 'U4 FAIL: reconcile withdraws the open link and asks for nothing, got %', v_res;
  END IF;
  IF (SELECT returnable_cents FROM prize_pool_returnable(v_t)) <> 10000 THEN
    RAISE EXCEPTION 'U4 FAIL: what was paid in goes back to the funder';
  END IF;

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
