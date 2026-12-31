-- =============================================================================
-- Concurrency test for one CHIP refund per checkout (#1258), in two real
-- sessions. supabase/tests/checkout_refunds.sql makes the same calls one after
-- the other.
--
-- Covers:
--   R0  two refunds of one player at the same time can't add up to more than they
--       paid (#1281)
--   R1  two players of one checkout refunded at the same time share one refund
--   R2  two sweeps claiming the same refund: one may send it, the other waits
--       and is refused
--   R3  CHIP's answer and its webhook settling at the same time: one entry per
--       player on the ledger, and only one of them reports it as new
--   R4  the webhook and the refund sweep claiming the refund summary at the same
--       time: one of them gets it (#1251)
--
-- HOW TO RUN: needs the dblink extension and a connection string dblink can use
-- to reach this same database. It COMMITS its fixtures (the second session
-- couldn't see them otherwise) and deletes them at the end, pass or fail, so run
-- it against a local or throwaway database, not production. It reads the same
-- capacity_race.conninfo setting as the other *_race.sql suites (see
-- supabase/tests/run.sh). A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS dblink;

DO $$
DECLARE
  v_conn  text := COALESCE(
    NULLIF(current_setting('capacity_race.conninfo', true), ''),
    'dbname=' || current_database()
  );
  v_org     uuid;
  v_t       uuid;
  v_payer    uuid;
  v_player   uuid;
  v_kid      uuid;
  v_checkout uuid;
  v_refund   integer;
  v_a       jsonb;
  v_b       jsonb;
  v_n       integer;
  v_tag     text := substr(md5(random()::text), 1, 8);
  v_queue   text := $q$
    INSERT INTO refunds (registration_id, payment_id, reason)
    SELECT p.registration_id, p.id, 'tournament_rescheduled'
    FROM payments p JOIN registrations r ON r.id = p.registration_id
    WHERE p.checkout_attempt_id = %L AND r.player_id = %L
  $q$;
  v_part    text := $q$
    INSERT INTO refunds (registration_id, payment_id, amount_cents, reason, note)
    SELECT p.registration_id, p.id, 6000, 'overcharged', 'Too much'
    FROM payments p JOIN registrations r ON r.id = p.registration_id
    WHERE p.checkout_attempt_id = %L AND r.player_id = %L
  $q$;
  v_error   text;
  v_cleanup text := $q$
    SET app.append_only_purge = 'on';
    DELETE FROM ledger            WHERE tournament_id = %1$L;
    RESET app.append_only_purge;
    DELETE FROM refunds           WHERE registration_id IN (SELECT id FROM registrations WHERE tournament_id = %1$L);
    DELETE FROM checkout_refunds  WHERE checkout_attempt_id IN (SELECT id FROM checkout_attempts WHERE tournament_id = %1$L);
    UPDATE registrations SET current_payment_id = NULL WHERE tournament_id = %1$L;
    DELETE FROM payments          WHERE tournament_id = %1$L;
    DELETE FROM checkout_attempts WHERE tournament_id = %1$L;
    DELETE FROM registrations     WHERE tournament_id = %1$L;
    DELETE FROM tournaments       WHERE id = %1$L;
    DELETE FROM players WHERE id IN (SELECT dependent_player_id FROM guardianships g JOIN users u ON u.id = g.guardian_user_id WHERE u.email LIKE 'refund-race-' || %3$L || '-%%');
    DELETE FROM auth.users             WHERE email LIKE 'refund-race-' || %3$L || '-%%';
    UPDATE organizations SET deleted_at = now() WHERE id = %2$L;
  $q$;
BEGIN
  PERFORM dblink_connect('race_a', v_conn);
  PERFORM dblink_connect('race_b', v_conn);

  BEGIN
    SELECT id INTO v_org FROM dblink('race_a', format(
      $q$WITH o AS (SELECT test.organization(%L) AS id),
           p AS (INSERT INTO organization_pricing_plans (organization_id, plan) SELECT id, 'standard' FROM o),
           e AS (UPDATE organizations SET email = %L WHERE id = (SELECT id FROM o)),
           a AS (INSERT INTO organizer_agreement_acceptances (organization_id, version)
                 SELECT id, current_organizer_agreement_version() FROM o)
         SELECT id FROM o$q$,
      'REFUND RACE ORG ' || v_tag, 'refund-race-' || v_tag || '@test.local')
    ) AS r(id uuid);
    SELECT id INTO v_t FROM dblink('race_a', format(
      $q$WITH t AS (INSERT INTO tournaments (
           organization_id, name, venue_name, venue_state, venue_city, timezone,
           start_date, end_date, registration_deadline,
           time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
         ) VALUES (
           %L, 'REFUND RACE T', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
           current_date + 30, current_date + 31, now() + interval '20 days',
           'classical', 5, 'swiss', 90, 0, 100, 'published', 't-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
         ) RETURNING id),
         f AS (INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) SELECT id, 1, 'standard', 10000 FROM t)
         SELECT id FROM t$q$, v_org)
    ) AS r(id uuid);

    -- One payer, two players, one paid checkout.
    SELECT id INTO v_payer FROM dblink('race_a', format(
      $q$SELECT test.account(%L, 'P', 'R')$q$, 'refund-race-' || v_tag || '-payer@test.local')) AS r(id uuid);
    SELECT id INTO v_player FROM dblink('race_a', format($q$SELECT test.player_of(%L)$q$, v_payer)) AS r(id uuid);
    PERFORM dblink_exec('race_a', format(
      $q$INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
         SELECT %L, test.dependent('Kid', %L, (current_date - interval '10 years')::date), 'parent', 'minor'$q$, v_payer, v_tag));
    SELECT id INTO v_kid FROM dblink('race_a', format(
      $q$SELECT dependent_player_id FROM guardianships WHERE guardian_user_id = %L$q$, v_payer)) AS r(id uuid);
    SELECT id INTO v_checkout FROM dblink('race_a', format(
      $q$SELECT (start_checkout(%L, %L, jsonb_build_array(
           jsonb_build_object('player_id', %L::uuid, 'entry_fee_id', 1),
           jsonb_build_object('player_id', %L::uuid, 'entry_fee_id', 1)))->>'checkout_attempt_id')::uuid$q$,
      v_payer, v_t, v_player, v_kid)) AS r(id uuid);
    PERFORM dblink_exec('race_a', format(
      $q$UPDATE checkout_attempts SET gateway_transaction_id = %L WHERE id = %L$q$, 'refund-race-' || v_tag, v_checkout));
    PERFORM * FROM dblink('race_a', format(
      $q$SELECT settle_checkout_attempt(%L, true, 20000, 'fpx_b2c')::text$q$, v_checkout)) AS r(res text);

    -- ===== R0: two refunds of one player at once =============================
    PERFORM dblink_exec('race_a', 'BEGIN');
    PERFORM dblink_exec('race_a', format(v_part, v_checkout, v_player));
    PERFORM dblink_send_query('race_b', format(v_part, v_checkout, v_player));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R0 FAIL: the second refund did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);
    v_error := dblink_error_message('race_b');
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);
    SELECT n INTO v_n FROM dblink('race_a', format(
      $q$SELECT sum(rf.amount_cents)::int FROM refunds rf JOIN payments p ON p.id = rf.payment_id WHERE p.checkout_attempt_id = %L$q$, v_checkout)) AS r(n integer);
    IF v_n <> 6000 OR v_error NOT LIKE '%REFUND_EXCEEDS_PAYMENT%' THEN
      RAISE EXCEPTION 'R0 FAIL: % cents queued of a 10000 fee, second session said %', v_n, v_error;
    END IF;
    PERFORM dblink_exec('race_a', format(
      $q$DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE checkout_attempt_id = %L)$q$, v_checkout));
    PERFORM dblink_exec('race_a', format(
      $q$DELETE FROM checkout_refunds WHERE checkout_attempt_id = %L$q$, v_checkout));
    RAISE NOTICE 'R0 PASS — refunds queued at once stop at what was paid';

    -- ===== R1: two players of one checkout refunded at once ==================
    PERFORM dblink_exec('race_a', 'BEGIN');
    PERFORM dblink_exec('race_a', format(v_queue, v_checkout, v_player));
    PERFORM dblink_send_query('race_b', format(v_queue, v_checkout, v_kid));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R1 FAIL: the second refund did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    PERFORM * FROM dblink_get_result('race_b') AS r(res text);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);
    SELECT n, id INTO v_n, v_refund FROM dblink('race_a', format(
      $q$SELECT count(*)::int, min(id) FROM checkout_refunds WHERE checkout_attempt_id = %L$q$, v_checkout)) AS r(n integer, id integer);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'R1 FAIL: % refunds for one checkout (expected 1)', v_n;
    END IF;
    RAISE NOTICE 'R1 PASS — two refunds queued at once share one CHIP refund';

    -- ===== R2: two sweeps at once ============================================
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT res INTO v_a FROM dblink('race_a', format(
      $q$SELECT claim_refund_fire(%s, '15 minutes')$q$, v_refund)) AS r(res jsonb);
    PERFORM dblink_send_query('race_b', format(
      $q$SELECT claim_refund_fire(%s, '15 minutes')$q$, v_refund));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R2 FAIL: the second claim did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    SELECT res INTO v_b FROM dblink_get_result('race_b') AS r(res jsonb);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res jsonb);
    IF NOT (v_a->>'claimed')::boolean OR (v_a->>'refund_amount_cents')::integer <> 20000
       OR (v_b->>'claimed')::boolean OR v_b->>'reason' <> 'in_flight' THEN
      RAISE EXCEPTION 'R2 FAIL: claims returned % and %', v_a, v_b;
    END IF;
    RAISE NOTICE 'R2 PASS — only one of two sweeps may send the refund';

    -- ===== R3: CHIP's answer and its webhook at once =========================
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT res INTO v_a FROM dblink('race_a', format(
      $q$SELECT settle_refund(%s, 'race-chip', true)$q$, v_refund)) AS r(res jsonb);
    PERFORM dblink_send_query('race_b', format(
      $q$SELECT settle_refund(%s, 'race-chip', true)$q$, v_refund));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R3 FAIL: the second settle did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    SELECT res INTO v_b FROM dblink_get_result('race_b') AS r(res jsonb);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res jsonb);
    SELECT n INTO v_n FROM dblink('race_a', format(
      $q$SELECT count(*)::int FROM ledger WHERE tournament_id = %L AND type = 'refund'$q$, v_t)) AS r(n integer);
    IF NOT (v_a->>'newly_settled')::boolean OR (v_b->>'newly_settled')::boolean OR v_n <> 2 THEN
      RAISE EXCEPTION 'R3 FAIL: settled as % and %, % entries (expected 2)', v_a, v_b, v_n;
    END IF;
    RAISE NOTICE 'R3 PASS — the refund settles once';

    -- ===== R4: the webhook and the sweep claim the summary at once ===========
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT n INTO v_n FROM dblink('race_a', format(
      $q$SELECT count(*)::int FROM claim_refund_summary(%L, %L, '24 hours')$q$, v_payer, v_t)) AS r(n integer);
    PERFORM dblink_send_query('race_b', format(
      $q$SELECT count(*)::int FROM claim_refund_summary(%L, %L, '24 hours')$q$, v_payer, v_t));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R4 FAIL: the second claim did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    SELECT v_n * 10 + n INTO v_n FROM dblink_get_result('race_b') AS r(n integer);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(n integer);
    IF v_n <> 20 THEN
      RAISE EXCEPTION 'R4 FAIL: the two claims got %/% lines (expected 2/0)', v_n / 10, v_n % 10;
    END IF;
    RAISE NOTICE 'R4 PASS — one summary is sent';

  EXCEPTION WHEN OTHERS THEN
    PERFORM dblink_cancel_query('race_a');
    PERFORM dblink_cancel_query('race_b');
    PERFORM dblink_disconnect('race_a');
    PERFORM dblink_disconnect('race_b');
    PERFORM dblink_connect('race_a', v_conn);
    PERFORM dblink_exec('race_a', format(v_cleanup, v_t, v_org, v_tag));
    PERFORM dblink_disconnect('race_a');
    RAISE;
  END;

  PERFORM dblink_exec('race_a', format(v_cleanup, v_t, v_org, v_tag));
  PERFORM dblink_disconnect('race_a');
  PERFORM dblink_disconnect('race_b');

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;
