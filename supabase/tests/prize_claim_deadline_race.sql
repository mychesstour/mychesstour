-- =============================================================================
-- Concurrency test for the prize claim cutoff (#668, in
-- 006_payment_functions.sql): the daily forfeit running while a
-- winner's late bank-details save claims the same award for sending, in two
-- real sessions.
--
-- forfeit_expired_prize_awards and claim_prize_award_send both lock the
-- tournament row, then the award, so they serialise. Whichever runs second
-- must see the first one's outcome: an award claimed before its deadline is
-- never forfeited mid-send, and a forfeited award is never sent.
--
-- The forfeit is run with p_now just past the tournament's deadline, so the
-- claim (real time, before the deadline) and the forfeit (as of the deadline)
-- can meet. Note that a forfeit as of a future instant considers every award
-- in the database, so run this only against a throwaway database.
--
-- Covers:
--   R1  claim first: the forfeit waits, then leaves the claimed award alone
--   R2  forfeit first: the claim waits, then is refused as not_claimable, and
--       the award stays forfeited
--
-- HOW TO RUN: as supabase/tests/prize_award_review_race.sql. It needs the
-- dblink extension and the capacity_race.conninfo setting, COMMITS its
-- fixtures and deletes them at the end, pass or fail, so run it against a
-- local or throwaway database, never production:
--
--   psql -d <db> \
--     -c "SET capacity_race.conninfo = 'host=localhost dbname=<db> user=postgres password=...'" \
--     -f supabase/tests/prize_claim_deadline_race.sql
--
-- A failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via
-- NOTICE.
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
  v_admin   uuid;
  v_users   uuid[];
  v_fund    uuid;
  v_bank    uuid;
  v_award_a uuid;
  v_award_b uuid;
  v_after   timestamptz;
  v_err     text;
  v_res     text;
  v_count   integer;
  v_state   text;
  v_tag     text := substr(md5(random()::text), 1, 8);
  v_cleanup text := $q$
    DELETE FROM prize_awards   WHERE tournament_id = %1$L;
    UPDATE prize_fundings SET payment_id = NULL, status = 'pending', paid_at = NULL
      WHERE tournament_id = %1$L;
    UPDATE registrations SET current_payment_id = NULL WHERE tournament_id = %1$L;
    DELETE FROM payments       WHERE tournament_id = %1$L;
    DELETE FROM checkout_attempts WHERE tournament_id = %1$L;
    DELETE FROM prize_fundings WHERE tournament_id = %1$L;
    DELETE FROM registrations  WHERE tournament_id = %1$L;
    DELETE FROM tournaments    WHERE id = %1$L;
    DELETE FROM auth.users          WHERE email LIKE 'prize-cd-race-' || %3$L || '-%%';
    UPDATE organizations SET deleted_at = now() WHERE id = %2$L;
  $q$;
BEGIN
  PERFORM dblink_connect('race_a', v_conn);
  PERFORM dblink_connect('race_b', v_conn);

  BEGIN
    -- ---- committed fixtures ----------------------------------------------
    -- A platform-distributed tournament that ended two days ago, with a fully
    -- funded RM500 pool and two approved awards, Open 1st (RM350) for R1 and
    -- Open 2nd (RM150) for R2, whose winners both have verified accounts. The
    -- R2 award is created after R1, so R1's forfeit can't take it.
    SELECT id INTO v_org FROM dblink('race_a', format(
      $q$INSERT INTO organizations (name, approval_status, entity_type, reviewed_at) VALUES (%L, 'approved', 'individual', now()) RETURNING id$q$,
      'PRIZE CD RACE ORG ' || v_tag)
    ) AS r(id uuid);

    SELECT array_agg(id ORDER BY id) INTO v_users FROM dblink('race_a', format(
      $q$SELECT test.account(format('prize-cd-race-%%s-%%s@test.local', %L, i), 'P' || i, 'T')
         FROM generate_series(1, 3) AS i$q$, v_tag)
    ) AS r(id uuid);
    v_admin := v_users[3];
    PERFORM dblink_exec('race_a', format(
      $q$DO $g$ BEGIN PERFORM test.grant(%1$L, 'platform_admin'); PERFORM test.grant(%1$L, 'owner', %2$L); END $g$ $q$, v_admin, v_org));

    SELECT id INTO v_t FROM dblink('race_a', format(
      $q$INSERT INTO tournaments (
           organization_id, name, venue_name, venue_state, venue_address, timezone,
           start_date, end_date, registration_deadline,
           format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, prizes, max_participants, status, slug, published_at, registration_closed_at
         ) VALUES (
           %L, 'PRIZE CD RACE T', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
           current_date - 3, current_date - 2, (current_date - 4)::timestamptz,
           'classical', 9, 'swiss',
           90, 30,
           '{"standard": {"amount_cents": 4000}}',
           '{"categories": [{"name": "Open", "funding": {"source": "sponsor", "funder_name": "Acme"},
              "entries": [{"place": "1st", "amount_cents": 35000}, {"place": "2nd", "amount_cents": 15000}]}],
             "special": [], "distribution": "platform"}',
           10, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 4)::timestamptz) - interval '1 day'), ((current_date - 4)::timestamptz)
         ) RETURNING id$q$, v_org)
    ) AS r(id uuid);

    SELECT id INTO v_fund FROM dblink('race_a', format(
      $q$INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents, chip_purchase_id)
         VALUES (%L, 'Acme', 'acme@sponsor.test', 50000, %L) RETURNING id$q$,
      v_t, 'prize_cd_race_' || v_tag)
    ) AS r(id uuid);
    PERFORM * FROM dblink('race_a', format(
      $q$SELECT settle_prize_funding(%L, true, 50000)::text$q$, v_fund)) AS r(res text);

    FOR i IN 1..2 LOOP
      PERFORM * FROM dblink('race_a', format(
        $q$SELECT test.settle_registration_payment(
             (test.create_registration_with_payment(test.pid(%L), %L, 'standard', 4000) ->> 'payment_id')::uuid, true, 4000)::text$q$,
        v_users[i], v_t)) AS r(res text);
      PERFORM * FROM dblink('race_a', format(
        $q$SELECT record_sensitive_data_consent(test.pid(%L), 'financial', true, '2026-11-19')::text$q$,
        v_users[i])) AS r(res text);
      SELECT id INTO v_bank FROM dblink('race_a', format(
        $q$SELECT (set_player_bank_account(test.pid(%L), 'MBBEMYKL', 'Maybank', 'Player', %L) ->> 'id')::uuid$q$,
        v_users[i], '51410000' || lpad(i::text, 4, '0'))) AS r(id uuid);
      PERFORM * FROM dblink('race_a', format(
        $q$SELECT settle_bank_account_verification(%L, %s, true, NULL, 'PLAYER', true)::text$q$,
        v_bank, 950000 + i)) AS r(res text);
    END LOOP;

    SELECT d INTO v_after FROM dblink('race_a', format(
      $q$SELECT prize_claim_deadline(%L) + interval '1 second'$q$, v_t)) AS r(d timestamptz);

    SELECT id INTO v_award_a FROM dblink('race_a', format(
      $q$SELECT review_prize_award(
           enter_prize_award(%L, test.pid(%L), 'Open', '1st', 35000, %L), %L, 'approve', NULL) ->> 'id'$q$,
      v_t, v_users[1], v_admin, v_admin)
    ) AS r(id uuid);

    -- ===== R1: claim first, then forfeit ======================================
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT res INTO v_res FROM dblink('race_a', format(
      $q$SELECT claim_prize_award_send(%L)$q$, v_award_a)) AS r(res text);
    IF v_res IS NOT NULL THEN
      RAISE EXCEPTION 'R1 FAIL: the claim before the deadline was refused (%)', v_res;
    END IF;

    PERFORM dblink_send_query('race_b', format(
      $q$SELECT count(*)::integer FROM forfeit_expired_prize_awards(%L)$q$, v_after));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R1 FAIL: the forfeit did not wait for the claim';
    END IF;

    PERFORM dblink_exec('race_a', 'COMMIT');

    SELECT n INTO v_count FROM dblink_get_result('race_b') AS r(n integer);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(n integer);
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'R1 FAIL: the forfeit took % award(s) after the claim', v_count;
    END IF;
    SELECT s INTO v_state FROM dblink('race_a', format(
      $q$SELECT status::text || '/' || (forfeited_at IS NULL)::text FROM prize_awards WHERE id = %L$q$,
      v_award_a)) AS r(s text);
    IF v_state <> 'processing/true' THEN
      RAISE EXCEPTION 'R1 FAIL: the claimed award ended as % (expected processing/true)', v_state;
    END IF;
    RAISE NOTICE 'R1 PASS — a forfeit waits on the tournament lock and leaves an award claimed before the deadline';

    -- ===== R2: forfeit first, then claim ======================================
    SELECT id INTO v_award_b FROM dblink('race_a', format(
      $q$SELECT review_prize_award(
           enter_prize_award(%L, test.pid(%L), 'Open', '2nd', 15000, %L), %L, 'approve', NULL) ->> 'id'$q$,
      v_t, v_users[2], v_admin, v_admin)
    ) AS r(id uuid);

    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT n INTO v_count FROM dblink('race_a', format(
      $q$SELECT count(*)::integer FROM forfeit_expired_prize_awards(%L)$q$, v_after)) AS r(n integer);
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'R2 FAIL: the forfeit took % award(s) (expected 1)', v_count;
    END IF;

    PERFORM dblink_send_query('race_b', format(
      $q$SELECT claim_prize_award_send(%L)$q$, v_award_b));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R2 FAIL: the claim did not wait for the forfeit';
    END IF;

    PERFORM dblink_exec('race_a', 'COMMIT');

    SELECT res INTO v_res FROM dblink_get_result('race_b') AS r(res text);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);
    IF v_res IS DISTINCT FROM 'not_claimable' THEN
      RAISE EXCEPTION 'R2 FAIL: claiming after the forfeit gave %', COALESCE(v_res, 'a claim');
    END IF;
    SELECT s INTO v_state FROM dblink('race_a', format(
      $q$SELECT status::text || '/' || (forfeited_at IS NULL)::text || '/' || (bank_account_id IS NULL)::text
         FROM prize_awards WHERE id = %L$q$,
      v_award_b)) AS r(s text);
    IF v_state <> 'failed/false/true' THEN
      RAISE EXCEPTION 'R2 FAIL: the forfeited award ended as % (expected failed/false/true)', v_state;
    END IF;
    RAISE NOTICE 'R2 PASS — a claim waits on the tournament lock and is refused once the award is forfeited';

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

  -- ---- cleanup -------------------------------------------------------------
  PERFORM dblink_exec('race_a', format(v_cleanup, v_t, v_org, v_tag));
  PERFORM dblink_disconnect('race_a');
  PERFORM dblink_disconnect('race_b');

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;
