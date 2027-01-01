-- =============================================================================
-- DB regression test: refunding part of an entry fee (#1281, ADR 0046)
--
--   P1  RM30 of RM80 for four players in one checkout: one CHIP refund of
--       RM120, four ledger entries of RM30, everyone stays confirmed with RM50
--       left, and our commission drops from RM5.60 to RM3.50 each
--   P2  a second partial refund works; one waiting refuses another; one for more
--       than is left is refused, for everybody asked for
--   P3  cancelling afterwards refunds what is left, once, and the balance and
--       our commission end at zero
--   P4  a partial refund still waiting when the tournament is cancelled goes out
--       with the rest, and the balance ends at zero
--   P5  the RM2 minimum applies to what the player ends up paying, up to that
--       amount
--   P6  refused while a payout is being sent, and after one until the
--       organizer's balance covers their share; then what is left is paid out
--   P7  a partial refund in the CHIP dashboard is recorded for a checkout with
--       one player, and not for one with several
--   P8  a chargeback of a partly refunded line is for what is left, commission
--       included, and a won dispute puts exactly that back
--   P9  taking a refund for new dates gives back what is left
--   P10 who may make one, the reason it needs, and who can be refunded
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

CREATE FUNCTION pg_temp.request(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_cancellation_requests (tournament_id, reason)
  VALUES (p_t, 'Venue lost') RETURNING id;
$$;

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, p_players uuid[], p_purchase text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := start_checkout(p_payer, p_t,
    (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(p_players) p));
BEGIN
  UPDATE checkout_attempts SET chip_purchase_id = p_purchase WHERE id = (v_res->>'checkout_attempt_id')::uuid;
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
  RETURN (v_res->>'checkout_attempt_id')::uuid;
END $$;

-- A payer with three dependents: their players, the payer's first.
CREATE FUNCTION pg_temp.family(p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  i      integer;
BEGIN
  PERFORM test.account('kr-' || p_name || '@test.local', p_name, 'Payer', v_user);
  FOR i IN 1..3 LOOP
    INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
    VALUES (v_user, test.dependent('Kid' || i, p_name, (current_date - interval '10 years')::date), 'parent', 'minor');
  END LOOP;
  RETURN v_user;
END $$;

CREATE FUNCTION pg_temp.players(p_user uuid) RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT test.player_of(p_user) || (
    SELECT array_agg(g.dependent_player_id ORDER BY p.first_name)
    FROM guardianships g JOIN players p ON p.id = g.dependent_player_id
    WHERE g.guardian_user_id = p_user);
$$;

CREATE FUNCTION pg_temp.cancel(p_t uuid) RETURNS void
LANGUAGE sql AS $$
  SELECT review_tournament_cancellation(pg_temp.request(p_t), (SELECT user_id FROM user_global_roles ORDER BY user_id LIMIT 1), 'approve', NULL);
$$;

CREATE FUNCTION pg_temp.queue(p_checkout uuid, VARIADIC p_players uuid[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT p.registration_id, p.id, 'tournament_rescheduled'
  FROM payments p JOIN registrations r ON r.id = p.registration_id
  WHERE p.checkout_attempt_id = p_checkout AND r.player_id = ANY (p_players);
$$;

CREATE FUNCTION pg_temp.reschedule(p_t uuid) RETURNS integer
LANGUAGE sql AS $$
  INSERT INTO tournament_reschedule_requests (tournament_id, reason, old_start_date, old_end_date, new_start_date, new_end_date)
  SELECT id, 'Hall flooded', start_date, end_date, start_date + 30, end_date + 30 FROM tournaments WHERE id = p_t
  RETURNING id;
$$;

-- The registrations of a checkout's players, in the order they were paid for.
CREATE FUNCTION pg_temp.regs(p_checkout uuid) RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT array_agg(registration_id ORDER BY id) FROM payments WHERE checkout_attempt_id = p_checkout;
$$;

CREATE FUNCTION pg_temp.finish(p_checkout uuid) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_id  integer;
  v_res jsonb;
BEGIN
  SELECT max(id) INTO v_id FROM checkout_refunds WHERE checkout_attempt_id = p_checkout AND processed_at IS NULL;
  v_res := claim_refund_fire(v_id, '0');
  PERFORM settle_refund(v_id, 'pr-' || v_id, true);
  RETURN (v_res->>'refund_amount_cents')::integer;
END $$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got anyelement, p_want anyelement) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_want, p_got;
  END IF;
END $$;

-- Gross collected, our commission and the organizer's balance.
CREATE FUNCTION pg_temp.balance(p_t uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT net_collected_cents || '/' || effective_platform_fee_cents || '/' || net_payout_cents
  FROM tournament_payout_summary WHERE tournament_id = p_t;
$$;

DO $$
DECLARE
  v_org   uuid := test.organization('PR ORG');
  v_admin uuid := test.admin();
  v_a     uuid := pg_temp.family('Ana');
  v_p     uuid[] := pg_temp.players(v_a);
  v_t     uuid;
  v_c     uuid;
  v_c2    uuid;
  v_r     uuid[];
  v_pay   bigint;
  v_res   jsonb;
  v_id    uuid;
  c_note  constant text := 'The fee was set to RM80 instead of RM50';
  v_call  constant text := 'SELECT refund_part_of_fee(%L, %L, %s, %L, %L)';
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== P1 =================================================================
  v_t := pg_temp.tournament(v_org, 'P1', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p, 'pr-1');
  v_r := pg_temp.regs(v_c);
  PERFORM pg_temp.expect('P1 before', pg_temp.balance(v_t), '32000/2240/29760');
  v_res := refund_part_of_fee(v_t, v_r, 3000, '  ' || c_note || ' ', v_admin);
  PERFORM pg_temp.expect('P1 result', (v_res->>'refunds') || ' ' || (v_res->>'total_cents'), '4 12000');
  PERFORM pg_temp.expect('P1 swept', (SELECT count(*) FROM list_unfired_cancellation_refunds('0', 100) WHERE tournament_id = v_t), 1::bigint);
  PERFORM pg_temp.expect('P1 one CHIP refund', pg_temp.finish(v_c), 12000);
  PERFORM pg_temp.expect('P1 entries',
    (SELECT string_agg(amount_cents || ' ' || platform_fee_cents, ',') FROM ledger WHERE tournament_id = v_t AND type = 'refund'),
    '-3000 -210,-3000 -210,-3000 -210,-3000 -210');
  PERFORM pg_temp.expect('P1 confirmed', (SELECT count(*) FROM registrations WHERE id = ANY (v_r) AND status = 'confirmed'), 4::bigint);
  SELECT current_payment_id INTO v_pay FROM registrations WHERE id = v_r[1];
  PERFORM pg_temp.expect('P1 left', refundable_cents(v_pay), 5000);
  PERFORM pg_temp.expect('P1 after', pg_temp.balance(v_t), '20000/1400/18600');
  PERFORM pg_temp.expect('P1 who and why', (SELECT note || created_by FROM refunds WHERE payment_id = v_pay), c_note || v_admin);
  RAISE NOTICE 'P1 PASS — part of each fee goes back, with its commission';

  -- ===== P2 =================================================================
  PERFORM refund_part_of_fee(v_t, v_r[1:1], 1000, c_note, v_admin);
  PERFORM pg_temp.expect_error('P2 waiting', pg_temp.error_of(format(v_call, v_t, v_r[1:2], 1000, c_note, v_admin)), 'P0001%REFUND_ALREADY_QUEUED%');
  PERFORM pg_temp.expect('P2 second', pg_temp.finish(v_c), 1000);
  PERFORM pg_temp.expect('P2 left', refundable_cents(v_pay), 4000);
  PERFORM pg_temp.expect_error('P2 too much', pg_temp.error_of(format(v_call, v_t, v_r, 4500, c_note, v_admin)), 'P0001%REFUND_EXCEEDS_PAYMENT: 4000%');
  PERFORM pg_temp.expect_error('P2 any writer', pg_temp.error_of(format(
    'INSERT INTO refunds (registration_id, payment_id, amount_cents, reason) VALUES (%L, %s, 4001, ''tournament_cancelled'')', v_r[1], v_pay)),
    '23514%REFUND_EXCEEDS_PAYMENT%');
  PERFORM pg_temp.expect('P2 nothing queued', (SELECT count(*) FROM checkout_refunds WHERE checkout_attempt_id = v_c), 2::bigint);
  RAISE NOTICE 'P2 PASS — several refunds, never more than was paid';

  -- ===== P3 =================================================================
  PERFORM pg_temp.cancel(v_t);
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT registration_id, id, 'tournament_cancelled' FROM payments WHERE checkout_attempt_id = v_c;
  PERFORM pg_temp.expect('P3 the rest', pg_temp.finish(v_c), 19000);
  PERFORM pg_temp.expect('P3 balance', pg_temp.balance(v_t), '0/0/0');
  PERFORM pg_temp.expect('P3 settled twice',
    (settle_refund((SELECT max(id) FROM checkout_refunds WHERE checkout_attempt_id = v_c), 'x', true)->>'newly_settled')::boolean, false);
  PERFORM pg_temp.expect('P3 still zero', pg_temp.balance(v_t), '0/0/0');
  RAISE NOTICE 'P3 PASS — a cancellation refunds what is left, once';

  -- ===== P4 =================================================================
  v_t := pg_temp.tournament(v_org, 'P4', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:2], 'pr-4');
  PERFORM refund_part_of_fee(v_t, (pg_temp.regs(v_c))[1:1], 3000, c_note, v_admin);
  PERFORM pg_temp.cancel(v_t);
  PERFORM pg_temp.expect('P4 one refund', (SELECT count(*) FROM checkout_refunds WHERE checkout_attempt_id = v_c), 1::bigint);
  PERFORM pg_temp.expect('P4 lines', (SELECT string_agg(amount_cents::text, ',' ORDER BY id) FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE checkout_attempt_id = v_c)), '3000,5000,8000');
  PERFORM pg_temp.expect('P4 amount', pg_temp.finish(v_c), 16000);
  PERFORM pg_temp.expect('P4 balance', pg_temp.balance(v_t), '0/0/0');
  RAISE NOTICE 'P4 PASS — a waiting partial refund goes out with the rest';

  -- ===== P5 =================================================================
  v_t := pg_temp.tournament(v_org, 'P5', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:1], 'pr-5');
  PERFORM refund_part_of_fee(v_t, pg_temp.regs(v_c), 7000, c_note, v_admin);
  PERFORM pg_temp.finish(v_c);
  PERFORM pg_temp.expect('P5 minimum', pg_temp.balance(v_t), '1000/200/800');
  PERFORM refund_part_of_fee(v_t, pg_temp.regs(v_c), 900, c_note, v_admin);
  PERFORM pg_temp.finish(v_c);
  PERFORM pg_temp.expect('P5 no more than is left', pg_temp.balance(v_t), '100/100/0');
  RAISE NOTICE 'P5 PASS — the minimum commission applies to what is left';

  -- ===== P6 =================================================================
  v_t := pg_temp.tournament(v_org, 'P6', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:2], 'pr-6');
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents, status, sent_at, chip_send_instruction_id)
  VALUES (v_t, v_org, 14880, 'processing', now(), 91281) RETURNING id INTO v_id;
  PERFORM pg_temp.expect_error('P6 sending', pg_temp.error_of(format(v_call, v_t, pg_temp.regs(v_c), 3000, c_note, v_admin)), 'P0001%REFUND_BLOCKED_BY_PAYOUT: sending%');
  UPDATE payouts SET status = 'paid', processed_at = now() WHERE id = v_id;
  INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, payout_id) VALUES ('payout', -14880, v_t, v_org, v_id);
  PERFORM pg_temp.expect_error('P6 short', pg_temp.error_of(format(v_call, v_t, pg_temp.regs(v_c), 3000, c_note, v_admin)), 'P0001%REFUND_BLOCKED_BY_PAYOUT: 5580%');
  PERFORM record_payout_adjustment(v_t, 5580, 'TRX', v_admin);
  PERFORM refund_part_of_fee(v_t, pg_temp.regs(v_c), 3000, c_note, v_admin);
  PERFORM pg_temp.expect('P6 payouts wait', tournament_payout_block_reason(v_t), 'refund_pending');
  PERFORM pg_temp.finish(v_c);
  PERFORM pg_temp.expect('P6 paid back', pg_temp.balance(v_t), '10000/700/0');
  RAISE NOTICE 'P6 PASS — payouts and partial refunds don''t cross';

  -- ===== P7 =================================================================
  v_t := pg_temp.tournament(v_org, 'P7', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:1], 'pr-7a');
  v_c2 := pg_temp.paid(v_a, v_t, v_p[2:3], 'pr-7b');
  PERFORM pg_temp.expect('P7 one player', record_out_of_band_refund('pr-7a', 'pr-dash-1', 3000)->>'recorded', 'true');
  PERFORM pg_temp.expect('P7 balance', pg_temp.balance(v_t), '21000/1470/19530');
  PERFORM pg_temp.expect('P7 redelivered', record_out_of_band_refund('pr-7a', 'pr-dash-1', 3000)->>'reason', 'already_recorded');
  PERFORM pg_temp.expect('P7 the rest', record_out_of_band_refund('pr-7a', 'pr-dash-2', 5000)->>'recorded', 'true');
  PERFORM pg_temp.expect('P7 several', record_out_of_band_refund('pr-7b', 'pr-dash-3', 3000)->>'reason', 'unmatched');
  RAISE NOTICE 'P7 PASS — a partial dashboard refund is recorded when it can only be one player''s';

  -- ===== P8 =================================================================
  v_t := pg_temp.tournament(v_org, 'P8', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:2], 'pr-8');
  PERFORM refund_part_of_fee(v_t, (pg_temp.regs(v_c))[1:1], 3000, c_note, v_admin);
  PERFORM pg_temp.finish(v_c);
  v_res := record_chargeback('pr-cb', 'pr-8', 5000);
  PERFORM pg_temp.expect('P8 booked', (v_res->>'booked_cents') || ' ' || (v_res->>'organizer_loss_cents'), '5000 4650');
  PERFORM pg_temp.expect('P8 lost', pg_temp.balance(v_t), '8000/560/7440');
  PERFORM pg_temp.expect('P8 listed', (SELECT organizer_loss_cents FROM list_chargebacks(v_t)), 4650);
  PERFORM pg_temp.expect_error('P8 not refundable', pg_temp.error_of(format(v_call, v_t, pg_temp.regs(v_c), 1000, c_note, v_admin)), 'P0001%REFUND_NOT_ALLOWED: charged_back%');
  PERFORM record_chargeback_reversal('pr-cb', 'pr-8');
  PERFORM pg_temp.expect('P8 won', pg_temp.balance(v_t), '13000/910/12090');
  RAISE NOTICE 'P8 PASS — a dispute is about what is left';

  -- ===== P9 =================================================================
  v_t := pg_temp.tournament(v_org, 'P9', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:1], 'pr-9');
  v_r := pg_temp.regs(v_c);
  PERFORM refund_part_of_fee(v_t, v_r, 3000, c_note, v_admin);
  PERFORM pg_temp.finish(v_c);
  PERFORM review_tournament_reschedule((
    pg_temp.reschedule(v_t)), v_admin, 'approve', NULL);
  v_res := choose_reschedule_options(v_c, v_a, jsonb_build_array(jsonb_build_object('registration_id', v_r[1], 'choice', 'refund')));
  PERFORM pg_temp.expect('P9 total', (v_res->>'refund_total_cents')::integer, 5000);
  PERFORM pg_temp.expect('P9 sent', pg_temp.finish(v_c), 5000);
  PERFORM pg_temp.expect('P9 balance', pg_temp.balance(v_t), '0/0/0');
  RAISE NOTICE 'P9 PASS — new dates refund what is left';

  -- ===== P10 ================================================================
  v_t := pg_temp.tournament(v_org, 'P10', 8000);
  v_c := pg_temp.paid(v_a, v_t, v_p[1:1], 'pr-10');
  v_r := pg_temp.regs(v_c);
  PERFORM pg_temp.expect_error('P10 not an admin', pg_temp.error_of(format(v_call, v_t, v_r, 1000, c_note, v_a)), '%REFUND_FORBIDDEN%');
  PERFORM pg_temp.expect_error('P10 no reason', pg_temp.error_of(format(v_call, v_t, v_r, 1000, '  ', v_admin)), '22023%');
  PERFORM pg_temp.expect_error('P10 no amount', pg_temp.error_of(format(v_call, v_t, v_r, 0, c_note, v_admin)), '22023%');
  PERFORM pg_temp.expect_error('P10 nobody', pg_temp.error_of(format(v_call, v_t, '{}', 1000, c_note, v_admin)), '22023%');
  PERFORM pg_temp.expect_error('P10 someone else''s player', pg_temp.error_of(format(v_call, v_t, v_r || gen_random_uuid(), 1000, c_note, v_admin)), 'P0001%REFUND_NOT_ALLOWED: player_not_paid%');
  PERFORM pg_temp.cancel(v_t);
  PERFORM pg_temp.expect_error('P10 cancelled', pg_temp.error_of(format(v_call, v_t, v_r, 1000, c_note, v_admin)), 'P0001%REFUND_NOT_ALLOWED: tournament_not_published%');
  IF has_function_privilege('authenticated', 'refund_part_of_fee(uuid, uuid[], integer, text, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'refundable_cents(bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'returned_commission(bigint, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'P10 FAIL: a client can call a refund function';
  END IF;
  RAISE NOTICE 'P10 PASS — admins only, with a reason, for players who paid';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
