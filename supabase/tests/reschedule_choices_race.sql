-- =============================================================================
-- Concurrency test for one reschedule choice per checkout (#1259), in two real
-- sessions: the payer sends the form twice at the same time, with different
-- answers. The second waits for the first and is refused, so one set of
-- answers is saved and one refund queued.
-- supabase/tests/reschedule_responses.sql makes the same calls one after the
-- other.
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
  v_regs     uuid[];
  v_error    text;
  v_n       integer;
  v_tag     text := substr(md5(random()::text), 1, 8);
  v_choose  text := $q$
    SELECT choose_reschedule_options(%L, %L, jsonb_build_array(
      jsonb_build_object('registration_id', %L::uuid, 'choice', %L::text),
      jsonb_build_object('registration_id', %L::uuid, 'choice', %L::text)))::text
  $q$;
  v_cleanup text := $q$
    SET app.append_only_purge = 'on';
    DELETE FROM ledger            WHERE tournament_id = %1$L;
    RESET app.append_only_purge;
    DELETE FROM tournament_reschedule_requests WHERE tournament_id = %1$L;
    DELETE FROM refunds           WHERE registration_id IN (SELECT id FROM registrations WHERE tournament_id = %1$L);
    DELETE FROM checkout_refunds  WHERE checkout_attempt_id IN (SELECT id FROM checkout_attempts WHERE tournament_id = %1$L);
    ALTER TABLE registrations DISABLE TRIGGER guard_withdrawn_registration;
    UPDATE registrations SET current_payment_id = NULL WHERE tournament_id = %1$L;
    ALTER TABLE registrations ENABLE TRIGGER guard_withdrawn_registration;
    DELETE FROM payments          WHERE tournament_id = %1$L;
    DELETE FROM checkout_attempts WHERE tournament_id = %1$L;
    DELETE FROM registrations     WHERE tournament_id = %1$L;
    DELETE FROM tournaments       WHERE id = %1$L;
    DELETE FROM players WHERE id IN (SELECT dependent_player_id FROM guardianships g JOIN users u ON u.id = g.guardian_user_id WHERE u.email LIKE 'choice-race-' || %3$L || '-%%');
    DELETE FROM auth.users             WHERE email LIKE 'choice-race-' || %3$L || '-%%';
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
      'CHOICE RACE ORG ' || v_tag, 'choice-race-' || v_tag || '@test.local')
    ) AS r(id uuid);
    SELECT id INTO v_t FROM dblink('race_a', format(
      $q$WITH t AS (INSERT INTO tournaments (
           organization_id, name, venue_name, venue_state, venue_city, timezone,
           start_date, end_date, registration_deadline,
           time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
         ) VALUES (
           %L, 'CHOICE RACE T', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
           current_date + 30, current_date + 31, now() + interval '20 days',
           'classical', 5, 'swiss', 90, 0, 100, 'published', 't-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
         ) RETURNING id),
         f AS (INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) SELECT id, 1, 'standard', 10000 FROM t)
         SELECT id FROM t$q$, v_org)
    ) AS r(id uuid);

    -- One payer, two players, one paid checkout.
    SELECT id INTO v_payer FROM dblink('race_a', format(
      $q$SELECT test.account(%L, 'P', 'R')$q$, 'choice-race-' || v_tag || '-payer@test.local')) AS r(id uuid);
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
      $q$UPDATE checkout_attempts SET gateway_transaction_id = %L WHERE id = %L$q$, 'choice-race-' || v_tag, v_checkout));
    PERFORM * FROM dblink('race_a', format(
      $q$SELECT settle_checkout_attempt(%L, true, 20000, 'fpx_b2c')::text$q$, v_checkout)) AS r(res text);

    SELECT ids INTO v_regs FROM dblink('race_a', format(
      $q$SELECT array_agg(registration_id ORDER BY id) FROM payments WHERE checkout_attempt_id = %L$q$, v_checkout)) AS r(ids uuid[]);
    PERFORM dblink_exec('race_a', format(
      $q$WITH q AS (
           INSERT INTO tournament_reschedule_requests (tournament_id, old_start_date, old_end_date,
             new_start_date, new_end_date, reason, status, reviewed_at, choice_deadline)
           SELECT id, start_date, end_date, start_date + 7, end_date + 7, 'Moved', 'approved', now(), now() + interval '3 days'
           FROM tournaments WHERE id = %1$L RETURNING id)
         INSERT INTO tournament_reschedule_responses (request_id, registration_id)
         SELECT q.id, r.id FROM q, registrations r WHERE r.tournament_id = %1$L$q$, v_t));

    PERFORM dblink_exec('race_a', 'BEGIN');
    PERFORM * FROM dblink('race_a', format(v_choose, v_checkout, v_payer, v_regs[1], 'refund', v_regs[2], 'keep')) AS r(res text);
    PERFORM dblink_send_query('race_b', format(v_choose, v_checkout, v_payer, v_regs[1], 'keep', v_regs[2], 'refund'));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'FAIL: the second form did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);
    v_error := dblink_error_message('race_b');
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);
    IF v_error NOT LIKE '%already_answered%' THEN
      RAISE EXCEPTION 'FAIL: the second form ended with %', v_error;
    END IF;
    SELECT n INTO v_n FROM dblink('race_a', format(
      $q$SELECT count(*)::int FROM tournament_reschedule_responses
         WHERE (registration_id = %L AND choice = 'refund') OR (registration_id = %L AND choice = 'keep')$q$,
      v_regs[1], v_regs[2])) AS r(n integer);
    IF v_n <> 2 THEN RAISE EXCEPTION 'FAIL: the answers are not the first form''s'; END IF;
    SELECT n INTO v_n FROM dblink('race_a', format(
      $q$SELECT count(*)::int FROM refunds WHERE registration_id IN (%L, %L)$q$, v_regs[1], v_regs[2])) AS r(n integer);
    IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL: % refunds (expected 1)', v_n; END IF;
    RAISE NOTICE 'PASS — two forms sent at once save one set of answers';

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
