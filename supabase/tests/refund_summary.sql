-- =============================================================================
-- DB regression test: one refund summary per payer and tournament (#1251)
--
--   S1  four refunds in separate checkouts that finish at different times are
--       claimed once, after the last one, all four together
--   S2  another tournament's refunds, and another payer's, are their own summary
--   S3  three completed and one failed: one summary with both outcomes. When
--       the failed one completes, one more, about that refund only
--   S4  a refund that doesn't finish holds the summary only for the longest
--       wait, then shows as processing; its own outcome is one more summary
--   S5  a second payment for the same entry and a dashboard refund are never in
--       a summary; a line that was charged back is neither listed nor waited for
--   S6  after a date change, a refund queued after the summary gets its own
--   S7  clients can't call these functions or read the notices
--   S8  each outcome told is one notice, kept, and telling a payer leaves the
--       refund's own row and audit trail alone
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it persists NOTHING. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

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
  UPDATE checkout_attempts SET gateway_transaction_id = p_purchase WHERE id = (v_res->>'checkout_attempt_id')::uuid;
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

-- Sends a checkout's open refund to CHIP and records the answer.
CREATE FUNCTION pg_temp.finish(p_checkout uuid, p_paid boolean) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_id integer;
BEGIN
  SELECT max(id) INTO v_id FROM checkout_refunds WHERE checkout_attempt_id = p_checkout AND processed_at IS NULL;
  PERFORM claim_refund_fire(v_id, '0');
  PERFORM settle_refund(v_id, CASE WHEN p_paid THEN 'rs-' || v_id END, p_paid);
END $$;

-- What claiming returns: each line's player and outcome.
CREATE FUNCTION pg_temp.claimed(p_payer uuid, p_t uuid, p_wait interval DEFAULT '24 hours') RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(split_part(p.first_name, ' ', 1) || ' ' || s.outcome, ', ' ORDER BY p.first_name)
  FROM claim_refund_summary(p_payer, p_t, p_wait) s
  JOIN refunds rf      ON rf.id = s.refund_id
  JOIN registrations r ON r.id = rf.registration_id
  JOIN players p       ON p.id = r.player_id;
$$;

CREATE FUNCTION pg_temp.expect(p_label text, p_got text, p_want text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, COALESCE(p_want, 'nothing'), COALESCE(p_got, 'nothing');
  END IF;
END $$;

DO $$
DECLARE
  v_org   uuid := test.organization('RS ORG');
  v_admin uuid := test.admin();
  v_a     uuid := pg_temp.family('Ana');
  v_b     uuid := pg_temp.family('Ben');
  v_p     uuid[] := pg_temp.players(v_a);
  v_t     uuid;
  v_t2    uuid;
  v_c     uuid[];
  v_other uuid;
  v_role  text;
  v_res   jsonb;
  v_audits bigint;
  v_seen  bigint;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');

  -- ===== S1, S2 =============================================================
  v_t  := pg_temp.tournament(v_org, 'S1', 4000);
  v_t2 := pg_temp.tournament(v_org, 'S2', 4000);
  FOR i IN 1..4 LOOP
    v_c[i] := pg_temp.paid(v_a, v_t, v_p[i:i], 'rs-1-' || i);
  END LOOP;
  v_other := pg_temp.paid(v_b, v_t, (pg_temp.players(v_b))[1:1], 'rs-1-b');
  v_c[5]  := pg_temp.paid(v_a, v_t2, v_p[1:1], 'rs-2');
  PERFORM pg_temp.cancel(v_t);
  PERFORM pg_temp.cancel(v_t2);
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.finish(v_c[i], true);
    PERFORM pg_temp.expect('S1 waiting', pg_temp.claimed(v_a, v_t), NULL);
  END LOOP;
  PERFORM pg_temp.finish(v_c[5], true);
  PERFORM pg_temp.expect('S2 other tournament', pg_temp.claimed(v_a, v_t2), 'Ana completed');
  PERFORM pg_temp.expect('S1 still waiting', pg_temp.claimed(v_a, v_t), NULL);
  PERFORM pg_temp.finish(v_c[4], true);
  IF (SELECT count(*) FROM list_due_refund_summaries('24 hours') WHERE tournament_id = v_t AND payer_user_id = v_a) <> 1 THEN
    RAISE EXCEPTION 'S1 FAIL: the summary should be listed as due once';
  END IF;
  PERFORM pg_temp.expect('S1', pg_temp.claimed(v_a, v_t), 'Ana completed, Kid1 completed, Kid2 completed, Kid3 completed');
  PERFORM pg_temp.expect('S1 again', pg_temp.claimed(v_a, v_t, '0'), NULL);
  PERFORM pg_temp.expect('S2 unfinished payer', pg_temp.claimed(v_b, v_t), NULL);
  PERFORM pg_temp.finish(v_other, true);
  PERFORM pg_temp.expect('S2 other payer', pg_temp.claimed(v_b, v_t), 'Ben completed');
  RAISE NOTICE 'S1, S2 PASS — one summary per payer and tournament, after the last refund';

  -- ===== S3 =================================================================
  v_t := pg_temp.tournament(v_org, 'S3', 4000);
  v_c[1] := pg_temp.paid(v_a, v_t, v_p[1:3], 'rs-3-1');
  v_c[2] := pg_temp.paid(v_a, v_t, v_p[4:4], 'rs-3-2');
  PERFORM pg_temp.cancel(v_t);
  PERFORM pg_temp.finish(v_c[1], true);
  PERFORM pg_temp.finish(v_c[2], false);
  PERFORM pg_temp.expect('S3', pg_temp.claimed(v_a, v_t), 'Ana completed, Kid1 completed, Kid2 completed, Kid3 failed');
  PERFORM pg_temp.finish(v_c[2], false);
  PERFORM pg_temp.expect('S3 failed again', pg_temp.claimed(v_a, v_t, '0'), NULL);
  PERFORM pg_temp.finish(v_c[2], true);
  SELECT count(*) INTO v_audits FROM audit_logs WHERE table_name = 'checkout_refunds';
  PERFORM pg_temp.expect('S3 later', pg_temp.claimed(v_a, v_t), 'Kid3 completed');
  RAISE NOTICE 'S3 PASS — a failed refund is told, and told again only when it completes';

  -- ===== S8 =================================================================
  PERFORM pg_temp.expect('S8 notices', (
    SELECT string_agg(n.outcome::text, ', ' ORDER BY n.outcome)
    FROM refund_notices n JOIN checkout_refunds cr ON cr.id = n.checkout_refund_id
    WHERE cr.checkout_attempt_id = v_c[2]), 'completed, failed');
  PERFORM pg_temp.expect('S8 one for three players', (
    SELECT string_agg(n.outcome::text, ', ')
    FROM refund_notices n JOIN checkout_refunds cr ON cr.id = n.checkout_refund_id
    WHERE cr.checkout_attempt_id = v_c[1]), 'completed');
  IF (SELECT count(*) FROM audit_logs WHERE table_name = 'checkout_refunds') <> v_audits THEN
    RAISE EXCEPTION 'S8 FAIL: telling the payer added to the refund''s audit trail';
  END IF;
  RAISE NOTICE 'S8 PASS — one notice per refund and outcome, nothing on the refund itself';

  -- ===== S4 =================================================================
  v_t := pg_temp.tournament(v_org, 'S4', 4000);
  v_c[1] := pg_temp.paid(v_a, v_t, v_p[1:1], 'rs-4-1');
  v_c[2] := pg_temp.paid(v_a, v_t, v_p[2:2], 'rs-4-2');
  PERFORM pg_temp.cancel(v_t);
  PERFORM pg_temp.expect('S4 none finished', pg_temp.claimed(v_a, v_t, '0'), NULL);
  PERFORM pg_temp.finish(v_c[1], true);
  PERFORM pg_temp.expect('S4 waiting', pg_temp.claimed(v_a, v_t), NULL);
  PERFORM pg_temp.expect('S4 waited', pg_temp.claimed(v_a, v_t, '0'), 'Ana completed, Kid1 processing');
  PERFORM pg_temp.expect('S4 no news', pg_temp.claimed(v_a, v_t, '0'), NULL);
  PERFORM pg_temp.finish(v_c[2], true);
  PERFORM pg_temp.expect('S4 later', pg_temp.claimed(v_a, v_t), 'Kid1 completed');
  RAISE NOTICE 'S4 PASS — a stuck refund holds the summary only so long';

  -- ===== S5 =================================================================
  v_t := pg_temp.tournament(v_org, 'S5', 4000);
  v_c[1] := pg_temp.paid(v_a, v_t, v_p[1:2], 'rs-5');
  v_res := record_out_of_band_refund('rs-5', 'rs-dashboard', 8000);
  PERFORM pg_temp.expect('S5 dashboard', pg_temp.claimed(v_a, v_t, '0'), NULL);
  v_t := pg_temp.tournament(v_org, 'S5 duplicate', 4000);
  v_c[1] := pg_temp.paid(v_a, v_t, v_p[1:1], 'rs-5b');
  INSERT INTO refunds (registration_id, payment_id, reason)
  SELECT registration_id, id, 'duplicate_payment' FROM payments WHERE checkout_attempt_id = v_c[1];
  PERFORM pg_temp.finish(v_c[1], true);
  PERFORM pg_temp.expect('S5 duplicate', pg_temp.claimed(v_a, v_t, '0'), NULL);

  v_t := pg_temp.tournament(v_org, 'S5 charged back', 4000);
  v_c[1] := pg_temp.paid(v_a, v_t, v_p[1:1], 'rs-5c');
  v_c[2] := pg_temp.paid(v_a, v_t, v_p[2:2], 'rs-5d');
  PERFORM pg_temp.cancel(v_t);
  PERFORM record_chargeback('rs-cb', 'rs-5d', 4000);
  PERFORM pg_temp.finish(v_c[1], true);
  PERFORM pg_temp.expect('S5 charged back', pg_temp.claimed(v_a, v_t), 'Ana completed');
  RAISE NOTICE 'S5 PASS — other refunds are left out';

  -- ===== S6 =================================================================
  v_t := pg_temp.tournament(v_org, 'S6', 4000);
  v_c[1] := pg_temp.paid(v_a, v_t, v_p[1:1], 'rs-6-1');
  v_c[2] := pg_temp.paid(v_a, v_t, v_p[2:2], 'rs-6-2');
  PERFORM pg_temp.queue(v_c[1], v_p[1]);
  PERFORM pg_temp.finish(v_c[1], true);
  PERFORM pg_temp.expect('S6 first', pg_temp.claimed(v_a, v_t), 'Ana completed');
  PERFORM pg_temp.queue(v_c[2], v_p[2]);
  PERFORM pg_temp.finish(v_c[2], true);
  PERFORM pg_temp.expect('S6 second', pg_temp.claimed(v_a, v_t), 'Kid1 completed');
  RAISE NOTICE 'S6 PASS — a summary doesn''t wait for choices still to be made';

  -- ===== S7 =================================================================
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'refund_summary_lines()', 'EXECUTE')
       OR has_function_privilege(v_role, 'list_due_refund_summaries(interval)', 'EXECUTE')
       OR has_function_privilege(v_role, 'claim_refund_summary(uuid, uuid, interval)', 'EXECUTE') THEN
      RAISE EXCEPTION 'S7 FAIL: % can call a refund summary function', v_role;
    END IF;
    EXECUTE format('SET LOCAL ROLE %I', v_role);
    BEGIN
      SELECT count(*) INTO v_seen FROM refund_notices;
    EXCEPTION WHEN insufficient_privilege THEN v_seen := 0;
    END;
    RESET ROLE;
    IF v_seen <> 0 THEN
      RAISE EXCEPTION 'S7 FAIL: % can read the refund notices', v_role;
    END IF;
  END LOOP;
  RAISE NOTICE 'S7 PASS — server only';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
