-- =============================================================================
-- DB regression test for tournament_reschedule_responses,
-- choose_reschedule_options and list_my_reschedule_choices (#1115, #592, #1259):
--   RS1 refusals: anyone but the payer, a player missing, repeated or from
--       another checkout, no choice, no response; none of them saves anything
--   RS2 four players, two refunds: one checkout refund for the two, whose
--       seats are freed; the other two stay; a second answer is refused;
--       cancelling the tournament later refunds the two who stayed at once
--   RS3 everyone keeping makes no refund; everyone refunded refunds the whole
--       purchase; two checkouts of one payer are answered separately
--   RS4 a free or charged-back entry has no choice, and is listed with why;
--       a checkout with nothing else has no form
--   RS5 after the deadline, or once cancelled, the form is refused and gone,
--       and the places are kept
--   RS6 the list: only the payer sees it, also for a player they no longer
--       look after; a payment that clears late gets a form
--   RS7 CHECKs: a refund choice needs its refund, a responder needs a time,
--       a choice needs a time
--   RS8 RLS: the player and whoever acts for them, and platform admins, read
--       a response; another player doesn't; no client writes one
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

CREATE FUNCTION pg_temp.approved_reschedule(p_t uuid, p_deadline timestamptz) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_req integer;
BEGIN
  INSERT INTO tournament_reschedule_requests (
    tournament_id, old_start_date, old_end_date, new_start_date, new_end_date, reason,
    status, reviewed_at, choice_deadline
  )
  SELECT id, start_date, end_date, start_date + 7, end_date + 7, 'Venue moved',
         'approved', now(), p_deadline
  FROM tournaments WHERE id = p_t
  RETURNING id INTO v_req;
  INSERT INTO tournament_reschedule_responses (request_id, registration_id)
  SELECT v_req, id FROM registrations WHERE tournament_id = p_t AND status = 'confirmed';
  RETURN v_req;
END $$;

CREATE FUNCTION pg_temp.paid(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_res jsonb := pg_temp.checkout(p_payer, p_t, VARIADIC p_players);
BEGIN
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true,
                                  (v_res->>'total_gross_cents')::integer, 'fpx_b2c');
  RETURN v_res;
END $$;

-- The registrations of a paid checkout, in the order the players were given.
CREATE FUNCTION pg_temp.regs(p_res jsonb) RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT array_agg((i->>'registration_id')::uuid ORDER BY n)
  FROM jsonb_array_elements(p_res->'items') WITH ORDINALITY AS x(i, n);
$$;

-- ['keep', 'refund'] for the registrations in the same positions.
CREATE FUNCTION pg_temp.answers(p_regs uuid[], VARIADIC p_choices text[]) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('registration_id', r, 'choice', c))
  FROM unnest(p_regs, p_choices) AS x(r, c);
$$;

CREATE FUNCTION pg_temp.choose_sql(p_attempt uuid, p_actor uuid, p_answers jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT format('SELECT choose_reschedule_options(%L, %L, %L)', p_attempt, p_actor, p_answers);
$$;

CREATE FUNCTION pg_temp.attempt(p_res jsonb) RETURNS uuid
LANGUAGE sql AS $$ SELECT (p_res->>'checkout_attempt_id')::uuid; $$;

-- What list_my_reschedule_choices shows an account: one text per row.
CREATE FUNCTION pg_temp.form(p_user uuid) RETURNS text[]
LANGUAGE plpgsql AS $$
DECLARE
  v_rows text[];
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT array_agg(first_name || ' ' || gross_amount_cents || CASE WHEN is_charged_back THEN ' disputed' ELSE '' END
                   ORDER BY checkout_attempt_id, first_name)
  INTO v_rows FROM list_my_reschedule_choices();
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN v_rows;
END $$;

CREATE FUNCTION pg_temp.add_kid(p_guardian uuid, p_name text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_kid uuid := test.dependent(p_name, 'PM', (current_date - interval '10 years')::date);
BEGIN
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
  VALUES (p_guardian, v_kid, 'parent', 'minor');
  RETURN v_kid;
END $$;

DO $$
DECLARE
  v_org     uuid := test.organization('RS ORG');
  v_admin   uuid := test.admin();
  v_a       uuid;
  v_b       uuid;
  v_kids    uuid[];
  v_t       uuid;
  v_t2      uuid;
  v_req     integer;
  v_cancel  integer;
  v_res     jsonb;
  v_out     jsonb;
  v_two     jsonb;
  v_regs    uuid[];
  v_regs_b  uuid[];
  v_att     uuid;
  v_seats   integer;
  v_late    jsonb;
  v_reg_a   uuid;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_a := pg_temp.family('rs-a@test.local');
  v_b := pg_temp.family('rs-b@test.local');
  v_kids := ARRAY[pg_temp.add_kid(v_a, 'Bea'), pg_temp.add_kid(v_a, 'Cal')];
  v_t := pg_temp.tournament(v_org, 'RS OPEN', 4000);
  v_res := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a), v_kids[1], v_kids[2]);
  v_regs := pg_temp.regs(v_res);
  v_att := pg_temp.attempt(v_res);
  v_two := pg_temp.paid(v_b, v_t, test.player_of(v_b), pg_temp.dependent_of(v_b));
  v_regs_b := pg_temp.regs(v_two);
  v_req := pg_temp.approved_reschedule(v_t, now() + interval '3 days');

  -- ===== RS1: refusals ======================================================
  PERFORM pg_temp.expect_error('RS1 another player',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_b, pg_temp.answers(v_regs, 'keep', 'keep', 'keep', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_FORBIDDEN%');
  PERFORM pg_temp.expect_error('RS1 no payer',
    pg_temp.error_of(pg_temp.choose_sql(v_att, NULL, pg_temp.answers(v_regs, 'keep', 'keep', 'keep', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_FORBIDDEN%');
  PERFORM pg_temp.expect_error('RS1 a player missing',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs[1:3], 'refund', 'refund', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_PLAYERS_MISMATCH%');
  PERFORM pg_temp.expect_error('RS1 a player from another checkout',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs[1:3] || v_regs_b[1], 'refund', 'keep', 'keep', 'refund'))),
    'P0001%RESCHEDULE_CHOICE_PLAYERS_MISMATCH%');
  PERFORM pg_temp.expect_error('RS1 one player too many',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs || v_regs_b[1], 'refund', 'keep', 'keep', 'keep', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_PLAYERS_MISMATCH%');
  PERFORM pg_temp.expect_error('RS1 a player twice',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs || v_regs[1], 'refund', 'keep', 'keep', 'keep', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_PLAYERS_MISMATCH%');
  PERFORM pg_temp.expect_error('RS1 no choice for a player',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs, 'refund', 'keep', 'keep', NULL))), '22023%');
  PERFORM pg_temp.expect_error('RS1 an unknown choice',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs, 'refund', 'keep', 'keep', 'later'))), '22023%');
  PERFORM pg_temp.expect_error('RS1 nothing sent', pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, NULL)), '22023%');
  PERFORM pg_temp.expect_error('RS1 no such checkout',
    pg_temp.error_of(pg_temp.choose_sql(gen_random_uuid(), v_a, '[]')), 'P0002%');
  IF EXISTS (SELECT 1 FROM tournament_reschedule_responses WHERE request_id = v_req AND choice IS NOT NULL)
     OR EXISTS (SELECT 1 FROM refunds)
     OR (SELECT count(*) FROM registrations WHERE tournament_id = v_t AND status = 'confirmed') <> 6 THEN
    RAISE EXCEPTION 'RS1 FAIL: a refused form saved something';
  END IF;
  RAISE NOTICE 'RS1 PASS — only the payer, with every player of the checkout once; a refusal saves nothing';

  -- ===== RS2: four players, two refunds =====================================
  v_seats := count_taken_seats(v_t);
  v_out := choose_reschedule_options(v_att, v_a, pg_temp.answers(v_regs, 'keep', 'refund', 'keep', 'refund'));
  IF (v_out->>'refunded')::integer <> 2 OR (v_out->>'refund_total_cents')::integer <> 8000
     OR (v_out->>'tournament_id')::uuid <> v_t OR v_out->>'responded_at' IS NULL THEN
    RAISE EXCEPTION 'RS2 FAIL: result %', v_out;
  END IF;
  IF (SELECT array_agg(c.choice ORDER BY x.n) FROM unnest(v_regs) WITH ORDINALITY x(id, n)
      JOIN tournament_reschedule_responses c ON c.registration_id = x.id
      WHERE c.responded_by = v_a AND c.responded_at IS NOT NULL) IS DISTINCT FROM
     ARRAY['keep', 'refund', 'keep', 'refund']::reschedule_choice[]
     OR (SELECT array_agg(r.status ORDER BY x.n) FROM unnest(v_regs) WITH ORDINALITY x(id, n)
         JOIN registrations r ON r.id = x.id) IS DISTINCT FROM
     ARRAY['confirmed', 'withdrawn', 'confirmed', 'withdrawn']::registration_status[] THEN
    RAISE EXCEPTION 'RS2 FAIL: the answers or places are wrong';
  END IF;
  IF count_taken_seats(v_t) <> v_seats - 2 THEN RAISE EXCEPTION 'RS2 FAIL: two seats should be free'; END IF;
  IF (SELECT (count(*), count(DISTINCT rf.checkout_refund_id), bool_and(rf.reason = 'tournament_rescheduled'
              AND rf.payment_id = r.current_payment_id AND c.refund_id = rf.id))
      FROM refunds rf JOIN registrations r ON r.id = rf.registration_id
      JOIN tournament_reschedule_responses c ON c.registration_id = r.id) IS DISTINCT FROM (2::bigint, 1::bigint, true) THEN
    RAISE EXCEPTION 'RS2 FAIL: the two players should share one refund';
  END IF;
  PERFORM pg_temp.expect_error('RS2 answered again',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs, 'keep', 'refund', 'keep', 'refund'))),
    'P0001%already_answered%');
  PERFORM pg_temp.expect_error('RS2 a refund for one who stayed',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs[1:1], 'refund'))), 'P0001%already_answered%');
  IF pg_temp.form(v_a) IS NOT NULL THEN RAISE EXCEPTION 'RS2 FAIL: an answered checkout still has a form'; END IF;

  UPDATE checkout_attempts SET gateway_transaction_id = 'rs-one' WHERE id = v_att;
  PERFORM claim_refund_fire((SELECT max(id) FROM checkout_refunds), '15 minutes');
  INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
  VALUES (v_t, v_a, 'Hall closed') RETURNING id INTO v_cancel;
  PERFORM review_tournament_cancellation(v_cancel, v_admin, 'approve', NULL);
  IF (SELECT (count(*), count(DISTINCT rf.checkout_refund_id), sum(p.gross_amount_cents))
      FROM refunds rf JOIN payments p ON p.id = rf.payment_id
      WHERE p.checkout_attempt_id = v_att AND rf.reason = 'tournament_cancelled')
     IS DISTINCT FROM (2::bigint, 1::bigint, 8000::bigint) THEN
    RAISE EXCEPTION 'RS2 FAIL: a later cancellation should refund the two who stayed, with one refund';
  END IF;
  PERFORM pg_temp.expect_error('RS2 cancelled',
    pg_temp.error_of(pg_temp.choose_sql(pg_temp.attempt(v_two), v_b, pg_temp.answers(v_regs_b, 'keep', 'keep'))),
    'P0001%tournament_cancelled%');
  IF pg_temp.form(v_b) IS NOT NULL THEN RAISE EXCEPTION 'RS2 FAIL: a cancelled tournament still has a form'; END IF;
  RAISE NOTICE 'RS2 PASS — one refund for two players, final, and the others are refunded if it is cancelled';

  -- ===== RS3: two checkouts of one payer ====================================
  v_t := pg_temp.tournament(v_org, 'RS TWO', 4000);
  v_res := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  v_two := pg_temp.paid(v_a, v_t, v_kids[1], v_kids[2]);
  PERFORM pg_temp.approved_reschedule(v_t, now() + interval '3 days');
  IF cardinality(pg_temp.form(v_a)) <> 4 THEN RAISE EXCEPTION 'RS3 FAIL: both checkouts should be listed'; END IF;
  v_out := choose_reschedule_options(pg_temp.attempt(v_res), v_a, pg_temp.answers(pg_temp.regs(v_res), 'keep', 'keep'));
  IF (v_out->>'refunded')::integer <> 0 OR (v_out->>'refund_total_cents')::integer <> 0
     OR EXISTS (SELECT 1 FROM refunds WHERE registration_id = ANY (pg_temp.regs(v_res))) THEN
    RAISE EXCEPTION 'RS3 FAIL: keeping every place should refund nothing';
  END IF;
  IF pg_temp.form(v_a) IS DISTINCT FROM ARRAY['Bea 4000', 'Cal 4000'] THEN
    RAISE EXCEPTION 'RS3 FAIL: the other checkout should still wait, got %', pg_temp.form(v_a);
  END IF;
  v_out := choose_reschedule_options(pg_temp.attempt(v_two), v_a, pg_temp.answers(pg_temp.regs(v_two), 'refund', 'refund'));
  IF (v_out->>'refund_total_cents')::integer <> (v_two->>'total_gross_cents')::integer THEN
    RAISE EXCEPTION 'RS3 FAIL: refunding everyone should refund the purchase, got %', v_out;
  END IF;
  RAISE NOTICE 'RS3 PASS — each checkout is answered on its own';

  -- ===== RS4: nothing to refund =============================================
  v_t := pg_temp.tournament(v_org, 'RS FREE', 4000);
  v_res := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a), v_kids[1]);
  v_regs := pg_temp.regs(v_res);
  v_att := pg_temp.attempt(v_res);
  UPDATE payments SET gross_amount_cents = 0, platform_fee_cents = 0, net_amount_cents = 0
  WHERE registration_id = v_regs[2];
  UPDATE checkout_attempts SET gateway_transaction_id = 'rs-cb' WHERE id = v_att;
  PERFORM record_chargeback('rs-cb-1', 'rs-cb', 4000);
  SELECT p.registration_id INTO v_reg_a FROM payments p WHERE p.checkout_attempt_id = v_att AND is_payment_charged_back(p.id);
  PERFORM pg_temp.approved_reschedule(v_t, now() + interval '3 days');
  IF (SELECT count(*) FROM unnest(pg_temp.form(v_a)) f WHERE f LIKE '% disputed') <> 1
     OR (SELECT count(*) FROM unnest(pg_temp.form(v_a)) f WHERE f LIKE '% 0') <> 1
     OR cardinality(pg_temp.form(v_a)) <> 3 THEN
    RAISE EXCEPTION 'RS4 FAIL: the form should list all three with why, got %', pg_temp.form(v_a);
  END IF;
  PERFORM pg_temp.expect_error('RS4 a free entry in the answers',
    pg_temp.error_of(pg_temp.choose_sql(v_att, v_a, pg_temp.answers(v_regs, 'keep', 'keep', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_PLAYERS_MISMATCH%');
  v_regs := array_remove(array_remove(v_regs, v_regs[2]), v_reg_a);
  PERFORM choose_reschedule_options(v_att, v_a, pg_temp.answers(v_regs, 'refund'));
  IF (SELECT count(*) FROM registrations WHERE tournament_id = v_t AND status = 'confirmed') <> 2
     OR (SELECT count(*) FROM tournament_reschedule_responses c JOIN registrations r ON r.id = c.registration_id
         WHERE r.tournament_id = v_t AND c.choice IS NULL) <> 2 THEN
    RAISE EXCEPTION 'RS4 FAIL: the free and the disputed entry should stay, unanswered';
  END IF;

  v_t2 := pg_temp.tournament(v_org, 'RS ALL FREE', 0);
  v_res := pg_temp.paid(v_b, v_t2, test.player_of(v_b));
  PERFORM pg_temp.approved_reschedule(v_t2, now() + interval '3 days');
  IF pg_temp.form(v_b) IS NOT NULL THEN RAISE EXCEPTION 'RS4 FAIL: a free checkout has a form'; END IF;
  PERFORM pg_temp.expect_error('RS4 nothing to refund',
    pg_temp.error_of(pg_temp.choose_sql(pg_temp.attempt(v_res), v_b, pg_temp.answers(pg_temp.regs(v_res), 'refund'))),
    'P0001%nothing_to_refund%');
  RAISE NOTICE 'RS4 PASS — an entry with nothing to refund has no choice, and says why';

  -- ===== RS5: the deadline ==================================================
  v_t := pg_temp.tournament(v_org, 'RS LATE', 4000);
  v_res := pg_temp.paid(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  v_req := pg_temp.approved_reschedule(v_t, now() + interval '3 days');
  UPDATE tournament_reschedule_requests SET choice_deadline = now() - interval '1 minute' WHERE id = v_req;
  PERFORM pg_temp.expect_error('RS5 deadline',
    pg_temp.error_of(pg_temp.choose_sql(pg_temp.attempt(v_res), v_a, pg_temp.answers(pg_temp.regs(v_res), 'keep', 'refund'))),
    'P0001%deadline_passed%');
  IF pg_temp.form(v_a) IS NOT NULL
     OR (SELECT count(*) FROM registrations WHERE tournament_id = v_t AND status = 'confirmed') <> 2 THEN
    RAISE EXCEPTION 'RS5 FAIL: after the deadline there is no form and both places are kept';
  END IF;
  RAISE NOTICE 'RS5 PASS — after the deadline the form is refused and the places are kept';

  -- ===== RS6: who sees the form =============================================
  v_t := pg_temp.tournament(v_org, 'RS PAYER', 4000);
  v_res := pg_temp.paid(v_a, v_t, v_kids[1], v_kids[2]);
  v_regs := pg_temp.regs(v_res);
  v_late := pg_temp.checkout(v_a, v_t, pg_temp.dependent_of(v_a));
  UPDATE checkout_attempts SET created_at = now() - interval '1 minute' WHERE id = pg_temp.attempt(v_late);
  v_req := pg_temp.approved_reschedule(v_t, now() + interval '3 days');
  UPDATE guardianships SET guardian_user_id = v_b WHERE dependent_player_id = v_kids[1];
  IF pg_temp.form(v_a) IS DISTINCT FROM ARRAY['Bea 4000', 'Cal 4000'] THEN
    RAISE EXCEPTION 'RS6 FAIL: the payer should see both players, got %', pg_temp.form(v_a);
  END IF;
  IF pg_temp.form(v_b) IS NOT NULL THEN RAISE EXCEPTION 'RS6 FAIL: a guardian who didn''t pay sees a form'; END IF;
  PERFORM pg_temp.expect_error('RS6 the guardian',
    pg_temp.error_of(pg_temp.choose_sql(pg_temp.attempt(v_res), v_b, pg_temp.answers(v_regs, 'refund', 'keep'))),
    'P0001%RESCHEDULE_CHOICE_FORBIDDEN%');
  PERFORM settle_checkout_attempt(pg_temp.attempt(v_late), true, 4000, 'fpx_b2c');
  IF cardinality(pg_temp.form(v_a)) <> 3 THEN RAISE EXCEPTION 'RS6 FAIL: a late payment should get a form'; END IF;
  PERFORM choose_reschedule_options(pg_temp.attempt(v_res), v_a, pg_temp.answers(v_regs, 'refund', 'keep'));
  IF (SELECT status FROM registrations WHERE id = v_regs[1]) <> 'withdrawn' THEN
    RAISE EXCEPTION 'RS6 FAIL: the payer should choose for a player they no longer look after';
  END IF;
  v_reg_a := (pg_temp.regs(v_late))[1];
  RAISE NOTICE 'RS6 PASS — the payer sees and answers the form, nobody else does';

  -- ===== RS7: CHECKs ========================================================
  PERFORM pg_temp.expect_error('RS7 refund without refund',
    pg_temp.error_of(format('UPDATE tournament_reschedule_responses SET choice = ''refund'', responded_at = now() WHERE request_id = %s AND registration_id = %L', v_req, v_reg_a)),
    '23514%chk_tournament_reschedule_responses_refund%');
  PERFORM pg_temp.expect_error('RS7 responder without time',
    pg_temp.error_of(format('UPDATE tournament_reschedule_responses SET responded_by = %L WHERE request_id = %s AND registration_id = %L', v_a, v_req, v_reg_a)),
    '23514%chk_tournament_reschedule_responses_responded_by%');
  PERFORM pg_temp.expect_error('RS7 choice without time',
    pg_temp.error_of(format('UPDATE tournament_reschedule_responses SET choice = ''keep'' WHERE request_id = %s AND registration_id = %L', v_req, v_reg_a)),
    '23514%chk_tournament_reschedule_responses_shape%');
  RAISE NOTICE 'RS7 PASS — a refund choice needs its refund, and a response needs its time';

  -- ===== RS8: RLS ===========================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_reschedule_responses WHERE request_id = v_req) <> 2 THEN
    RESET ROLE;
    RAISE EXCEPTION 'RS8 FAIL: the guardian should read their dependents'' responses';
  END IF;
  BEGIN
    UPDATE tournament_reschedule_responses SET choice = 'keep', responded_at = now() WHERE registration_id = v_reg_a;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  IF (SELECT array_agg(registration_id) FROM tournament_reschedule_responses WHERE request_id = v_req)
     IS DISTINCT FROM ARRAY[v_regs[1]] THEN
    RESET ROLE;
    RAISE EXCEPTION 'RS8 FAIL: another account should read only the response of the player they look after';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  IF (SELECT count(*) FROM tournament_reschedule_responses WHERE request_id = v_req) <> 3 THEN
    RESET ROLE;
    RAISE EXCEPTION 'RS8 FAIL: a platform admin should read every response';
  END IF;
  RESET ROLE;
  IF (SELECT choice FROM tournament_reschedule_responses WHERE registration_id = v_reg_a) IS NOT NULL THEN
    RAISE EXCEPTION 'RS8 FAIL: a client update went through';
  END IF;
  RAISE NOTICE 'RS8 PASS — players read their own responses, admins read all, no client writes';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
