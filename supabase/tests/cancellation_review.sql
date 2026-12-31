-- =============================================================================
-- DB regression test for review_tournament_cancellation (#1114):
--   V1  approve: the request is approved by the reviewer, the tournament is
--       cancelled, and a tournament_cancelled refund is queued for every
--       confirmed registration whose current line is on a paid attempt and
--       charged something, pinned to that line; a free line, a pending hold
--       and a cancelled registration get none
--   V2  the queue is idempotent: a registration that already has a refund
--       keeps it
--   V3  reject needs a note (22023) and leaves the tournament published; the
--       request takes the note; reviewing twice is P0001, an unknown request
--       P0002, a reviewer without the permission 42501, a bad action 22023
--   V4  approve is refused (CANCELLATION_BLOCKED_BY_PAYOUT) while a payout
--       is being sent, and once money has been paid out and what is held
--       can't cover the refunds; nothing changes
--   V5  a line whose money went back through a chargeback gets no refund;
--       winning that dispute later reports what must be refunded by hand
--   V6  a refund already waiting counts towards what must be covered, unless
--       its payment is charged back
--   V7  approve is refused (CANCELLATION_NOT_ALLOWED) from the start date in
--       the tournament's own time zone, and works the day before (#1186)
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

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_fee integer) RETURNS uuid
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
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'pm-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', p_fee);
  RETURN v_t;
END $$;

-- Published, starting on the date it is now on Kiritimati, in its own zone.
CREATE FUNCTION pg_temp.starting_today(p_org uuid, p_name text, p_timezone text) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, timezone,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam', p_timezone,
    (now() AT TIME ZONE 'Pacific/Kiritimati')::date, (now() AT TIME ZONE 'Pacific/Kiritimati')::date + 1, now() - interval '1 day',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'pm-' || gen_random_uuid(), now() - interval '3 days', now() - interval '1 day'
  ) RETURNING id;
$$;

CREATE FUNCTION pg_temp.checkout(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT start_checkout(p_payer, p_t,
    (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(p_players) p));
$$;

-- Moves an attempt's hold into the past, as if it was started 20 minutes ago.
CREATE FUNCTION pg_temp.lapse(p_attempt uuid) RETURNS void
LANGUAGE sql AS $$
  UPDATE checkout_attempts
  SET created_at = now() - interval '20 minutes', due_at = now() - interval '10 minutes'
  WHERE id = p_attempt;
$$;

-- A payer with a dependent: returns the payer's user id; the payer's own
-- player and the dependent are test.player_of(payer) and the dependent query.
CREATE FUNCTION pg_temp.family(p_email text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_dep  uuid;
BEGIN
  PERFORM test.account(p_email, split_part(p_email, '@', 1), 'PM', v_user);
  v_dep := test.dependent('Kid', split_part(p_email, '@', 1), (current_date - interval '10 years')::date);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
  VALUES (v_user, v_dep, 'parent', 'minor');
  RETURN v_user;
END $$;

CREATE FUNCTION pg_temp.dependent_of(p_user uuid) RETURNS uuid
LANGUAGE sql AS $$
  SELECT dependent_player_id FROM guardianships WHERE guardian_user_id = p_user LIMIT 1;
$$;

CREATE FUNCTION pg_temp.request(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_cancellation_requests (tournament_id, reason)
  VALUES (p_t, 'Venue lost') RETURNING id;
$$;

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := pg_temp.checkout(p_payer, p_t, VARIADIC p_players);
BEGIN
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
  RETURN v_res;
END $$;

DO $$
DECLARE
  v_org     uuid := test.organization('CR ORG');
  v_admin   uuid := test.admin();
  v_owner   uuid := test.account('cr-owner@test.local', 'O', 'C');
  v_a       uuid;
  v_b       uuid;
  v_c       uuid;
  v_d       uuid;
  v_t       uuid;
  v_free    uuid;
  v_req     integer;
  v_res_a   jsonb;
  v_res_b   jsonb;
  v_err     text;
  v_payout  uuid;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  PERFORM test.grant(v_owner, 'owner', v_org);
  v_a := pg_temp.family('cr-a@test.local');
  v_b := pg_temp.family('cr-b@test.local');
  v_c := pg_temp.family('cr-c@test.local');
  v_d := pg_temp.family('cr-d@test.local');

  -- ===== V1: approve queues a refund per paid line ==========================
  v_t := pg_temp.tournament(v_org, 'CR OPEN', 4000);
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents, titles)
  VALUES (v_t, 2, 'titled_players', 0, ARRAY['GM']::chess_title[]);
  v_res_a := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  PERFORM pg_temp.checkout(v_b, v_t, test.player_of(v_b));
  v_res_b := pg_temp.checkout(v_c, v_t, test.player_of(v_c));
  PERFORM settle_checkout_attempt((v_res_b->>'checkout_attempt_id')::uuid, false, NULL, NULL);
  INSERT INTO fide_players (id, name, title) VALUES (9200001, 'Grandmaster, Gail', 'GM');
  UPDATE players SET fide_id = 9200001, fide_rating_verified = true WHERE id = test.player_of(v_d);
  PERFORM settle_checkout_attempt(((start_checkout(v_d, v_t,
    jsonb_build_array(jsonb_build_object('player_id', test.player_of(v_d), 'entry_fee_id', 2))))->>'checkout_attempt_id')::uuid,
    true, 0, 'free');

  v_req := pg_temp.request(v_t);
  PERFORM review_tournament_cancellation(v_req, v_admin, 'approve', NULL);
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'cancelled'
     OR (SELECT (status, reviewed_by) FROM tournament_cancellation_requests WHERE id = v_req)
        IS DISTINCT FROM ('approved'::approval_status, v_admin) THEN
    RAISE EXCEPTION 'V1 FAIL: the request should be approved by the admin and the tournament cancelled';
  END IF;
  IF (SELECT array_agg(f.payment_id ORDER BY f.payment_id) FROM refunds f
      JOIN registrations r ON r.id = f.registration_id WHERE r.tournament_id = v_t)
     IS DISTINCT FROM (SELECT array_agg(p.id ORDER BY p.id) FROM payments p
                       WHERE p.checkout_attempt_id = (v_res_a->>'checkout_attempt_id')::uuid) THEN
    RAISE EXCEPTION 'V1 FAIL: refunds should be exactly the two paid lines, got %',
      (SELECT array_agg(f.payment_id) FROM refunds f JOIN registrations r ON r.id = f.registration_id WHERE r.tournament_id = v_t);
  END IF;
  IF EXISTS (SELECT 1 FROM refunds f JOIN registrations r ON r.id = f.registration_id
             JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
             WHERE r.tournament_id = v_t
               AND (f.reason <> 'tournament_cancelled' OR f.payment_id <> r.current_payment_id
                    OR cr.processed_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'V1 FAIL: each refund is a queued tournament_cancelled refund of its current line';
  END IF;
  RAISE NOTICE 'V1 PASS — approving cancels the tournament and queues a refund per paid line, none for free or unpaid ones';

  -- ===== V2: the queue is idempotent ========================================
  v_t := pg_temp.tournament(v_org, 'CR AGAIN', 4000);
  v_res_a := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT r.id, r.current_payment_id, 'tournament_rescheduled'
  FROM registrations r WHERE r.player_id = test.player_of(v_a) AND r.tournament_id = v_t;
  PERFORM review_tournament_cancellation(pg_temp.request(v_t), v_admin, 'approve', NULL);
  IF (SELECT count(*) FROM refunds f JOIN registrations r ON r.id = f.registration_id WHERE r.tournament_id = v_t) <> 2
     OR (SELECT f.reason FROM refunds f JOIN registrations r ON r.id = f.registration_id
         WHERE r.player_id = test.player_of(v_a) AND r.tournament_id = v_t) <> 'tournament_rescheduled' THEN
    RAISE EXCEPTION 'V2 FAIL: an existing refund should stay and the other line be queued';
  END IF;
  RAISE NOTICE 'V2 PASS — a registration that already has a refund keeps it';

  -- ===== V3: reject and refusals ============================================
  v_t := pg_temp.tournament(v_org, 'CR REJECT', 4000);
  v_req := pg_temp.request(v_t);
  PERFORM pg_temp.expect_error('V3 reject without note',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''reject'', ''  '')', v_req, v_admin)), '22023%');
  PERFORM pg_temp.expect_error('V3 bad action',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''maybe'', NULL)', v_req, v_admin)), '22023%');
  PERFORM pg_temp.expect_error('V3 not an admin',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''approve'', NULL)', v_req, v_owner)), '42501%');
  PERFORM pg_temp.expect_error('V3 unknown',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(2147483647, %L, ''approve'', NULL)', v_admin)), 'P0002%');
  PERFORM review_tournament_cancellation(v_req, v_admin, 'reject', ' Not enough notice ');
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'published'
     OR (SELECT (status, review_note) FROM tournament_cancellation_requests WHERE id = v_req)
        IS DISTINCT FROM ('rejected'::approval_status, 'Not enough notice'::text) THEN
    RAISE EXCEPTION 'V3 FAIL: a rejection keeps the tournament and records the trimmed note';
  END IF;
  PERFORM pg_temp.expect_error('V3 twice',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''approve'', NULL)', v_req, v_admin)), 'P0001%already reviewed%');
  RAISE NOTICE 'V3 PASS — reject needs a note; twice, unknown, unauthorised and bad actions are refused';

  -- ===== V4: payouts block an approval ======================================
  v_t := pg_temp.tournament(v_org, 'CR PAID OUT', 4000);
  PERFORM pg_temp.paid(v_a, v_t, test.player_of(v_a));
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at)
  VALUES (v_t, v_org, 3000, 'processing', now()) RETURNING id INTO v_payout;
  v_req := pg_temp.request(v_t);
  PERFORM pg_temp.expect_error('V4 payout being sent',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''approve'', NULL)', v_req, v_admin)),
    'P0001%CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent%');
  UPDATE payouts SET status = 'paid', processed_at = now() WHERE id = v_payout;
  INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payout_id)
  VALUES ('payout', -3000, 'MYR', v_t, v_org, v_payout);
  PERFORM pg_temp.expect_error('V4 paid out',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''approve'', NULL)', v_req, v_admin)),
    'P0001%CANCELLATION_BLOCKED_BY_PAYOUT: 3000 cents paid out, 3000 cents short of the refunds%');
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'published'
     OR (SELECT status FROM tournament_cancellation_requests WHERE id = v_req) <> 'pending'
     OR EXISTS (SELECT 1 FROM refunds f JOIN registrations r ON r.id = f.registration_id WHERE r.tournament_id = v_t) THEN
    RAISE EXCEPTION 'V4 FAIL: a refused approval should change nothing';
  END IF;
  INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, manual_reference)
  VALUES ('adjustment', 3000, 'MYR', v_t, v_org, 'TRX-repaid');
  PERFORM review_tournament_cancellation(v_req, v_admin, 'approve', NULL);
  RAISE NOTICE 'V4 PASS — a payout being sent, or paid out beyond what is held, blocks an approval until repaid';

  -- ===== V5: a charged-back line is not refunded again ======================
  v_t := pg_temp.tournament(v_org, 'CR DISPUTED', 4000);
  v_res_a := pg_temp.paid(v_a, v_t, test.player_of(v_a));
  v_res_b := pg_temp.paid(v_b, v_t, test.player_of(v_b));
  UPDATE checkout_attempts SET gateway_transaction_id = 'cr-v5' WHERE id = (v_res_a->>'checkout_attempt_id')::uuid;
  IF (record_chargeback('cr-v5-cb', 'cr-v5', (v_res_a->>'total_gross_cents')::integer)->>'booked_cents')::integer = 0 THEN
    RAISE EXCEPTION 'V5 SETUP FAIL: the dispute should be booked';
  END IF;
  PERFORM review_tournament_cancellation(pg_temp.request(v_t), v_admin, 'approve', NULL);
  IF (SELECT array_agg(r.player_id) FROM refunds f JOIN registrations r ON r.id = f.registration_id WHERE r.tournament_id = v_t)
     IS DISTINCT FROM ARRAY[test.player_of(v_b)] THEN
    RAISE EXCEPTION 'V5 FAIL: only the undisputed player should be refunded';
  END IF;
  v_res_b := record_chargeback_reversal('cr-v5-cb', 'cr-v5');
  IF (v_res_b->>'refund_by_hand_cents')::integer IS DISTINCT FROM (v_res_a->>'total_gross_cents')::integer THEN
    RAISE EXCEPTION 'V5 FAIL: a dispute won after the cancellation should report the refund owed, got %', v_res_b;
  END IF;
  RAISE NOTICE 'V5 PASS — a charged-back player is not refunded again, and a dispute won later reports what is owed';

  -- ===== V6: a refund already waiting is owed too ===========================
  -- The refund waits through a dispute closed as lost, the organizer is paid,
  -- then CHIP reverses the dispute.
  v_t := pg_temp.tournament(v_org, 'CR WAITING', 4000);
  v_res_a := pg_temp.paid(v_a, v_t, test.player_of(v_a));
  PERFORM pg_temp.paid(v_b, v_t, test.player_of(v_b));
  UPDATE checkout_attempts SET gateway_transaction_id = 'cr-waiting' WHERE id = (v_res_a->>'checkout_attempt_id')::uuid;
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT r.id, r.current_payment_id, 'tournament_rescheduled'
  FROM registrations r WHERE r.player_id = test.player_of(v_a) AND r.tournament_id = v_t;
  PERFORM record_chargeback('cr-waiting-cb', 'cr-waiting', 4000, 'visa');
  PERFORM close_chargeback((SELECT id FROM chargebacks WHERE gateway_chargeback_id = 'cr-waiting-cb'), v_admin);
  IF tournament_payout_block_reason(v_t) IS NOT NULL THEN
    RAISE EXCEPTION 'V6 FAIL: a lost dispute should not hold the payout, got %', tournament_payout_block_reason(v_t);
  END IF;
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at, processed_at)
  VALUES (v_t, v_org, 3500, 'paid', now(), now()) RETURNING id INTO v_payout;
  INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payout_id)
  VALUES ('payout', -3500, 'MYR', v_t, v_org, v_payout);
  v_req := pg_temp.request(v_t);
  PERFORM pg_temp.expect_error('V6 dispute lost',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''approve'', NULL)', v_req, v_admin)),
    'P0001%CANCELLATION_BLOCKED_BY_PAYOUT: 3500 cents paid out, 3500 cents short of the refunds%');
  PERFORM record_chargeback_reversal('cr-waiting-cb', 'cr-waiting');
  PERFORM pg_temp.expect_error('V6 refund waiting',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, ''approve'', NULL)', v_req, v_admin)),
    'P0001%CANCELLATION_BLOCKED_BY_PAYOUT: 3500 cents paid out, 3500 cents short of the refunds%');
  INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, manual_reference)
  VALUES ('adjustment', 3500, 'MYR', v_t, v_org, 'TRX-repaid-2');
  PERFORM review_tournament_cancellation(v_req, v_admin, 'approve', NULL);
  IF (SELECT count(*) FROM refunds f JOIN registrations r ON r.id = f.registration_id WHERE r.tournament_id = v_t) <> 2 THEN
    RAISE EXCEPTION 'V6 FAIL: both players should have one refund each';
  END IF;
  RAISE NOTICE 'V6 PASS — a refund already waiting counts towards the shortfall, unless its payment is charged back';

  -- ===== V7: not once the tournament has started ============================
  -- It's always a later date on Kiritimati (UTC+14) than at UTC-12.
  v_req := pg_temp.request(pg_temp.starting_today(v_org, 'CR STARTED', 'Pacific/Kiritimati'));
  PERFORM pg_temp.expect_error('V7 on the start date',
    pg_temp.error_of(format('SELECT review_tournament_cancellation(%s, %L, %L, NULL)', v_req, v_admin, 'approve')),
    'P0001 CANCELLATION_NOT_ALLOWED: tournament_started');
  v_t := pg_temp.starting_today(v_org, 'CR TOMORROW', 'Etc/GMT+12');
  v_req := pg_temp.request(v_t);
  PERFORM review_tournament_cancellation(v_req, v_admin, 'approve', NULL);
  IF (SELECT status FROM tournaments WHERE id = v_t) <> 'cancelled' THEN
    RAISE EXCEPTION 'V7 FAIL: the day before the start it should be cancelled';
  END IF;
  RAISE NOTICE 'V7 PASS — refused from the start date, in the tournament''s time zone';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
