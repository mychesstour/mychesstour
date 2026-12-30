-- =============================================================================
-- Concurrency test for MCT IDs (#1260): two players of one country saved at the
-- same time, in two real sessions, get different numbers, and one that is
-- rolled back leaves no gap. supabase/tests/mct_ids.sql covers the rest.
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
  v_conn text := COALESCE(
    NULLIF(current_setting('capacity_race.conninfo', true), ''),
    'dbname=' || current_database()
  );
  v_add  text := $q$
    WITH p AS (
      INSERT INTO players (first_name, last_name, nationality) VALUES ('MCT', 'Race', 'XR') RETURNING id, mct_id
    ), d AS (
      INSERT INTO player_details (player_id, date_of_birth) SELECT id, DATE '1990-01-01' FROM p
    )
    SELECT mct_id FROM p
  $q$;
  v_cleanup text := $q$
    DELETE FROM players WHERE nationality = 'XR';
    DELETE FROM mct_id_counters WHERE country = 'XR';
  $q$;
  v_first text;
  v_a     text;
  v_b     text;
BEGIN
  PERFORM dblink_connect('race_a', v_conn);
  PERFORM dblink_connect('race_b', v_conn);

  BEGIN
    -- ===== R1: both saved ====================================================
    -- The country's counter exists already, then two sessions want the next.
    SELECT id INTO v_first FROM dblink('race_a', v_add) AS r(id text);
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT id INTO v_a FROM dblink('race_a', v_add) AS r(id text);
    PERFORM dblink_send_query('race_b', v_add);
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R1 FAIL: the second player did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');
    SELECT id INTO v_b FROM dblink_get_result('race_b') AS r(id text);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(id text);
    IF ARRAY[v_first, v_a, v_b] IS DISTINCT FROM ARRAY['XR10000001', 'XR10000002', 'XR10000003'] THEN
      RAISE EXCEPTION 'R1 FAIL: got %, %, %', v_first, v_a, v_b;
    END IF;
    RAISE NOTICE 'R1 PASS — two players saved at once get different numbers';

    -- ===== R2: the first is rolled back ======================================
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT id INTO v_a FROM dblink('race_a', v_add) AS r(id text);
    PERFORM dblink_send_query('race_b', v_add);
    PERFORM pg_sleep(0.5);
    PERFORM dblink_exec('race_a', 'ROLLBACK');
    SELECT id INTO v_b FROM dblink_get_result('race_b') AS r(id text);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(id text);
    IF v_b IS DISTINCT FROM 'XR10000004' THEN
      RAISE EXCEPTION 'R2 FAIL: got % after a rollback (expected XR10000004)', v_b;
    END IF;
    RAISE NOTICE 'R2 PASS — a save that is rolled back leaves no gap';

  EXCEPTION WHEN OTHERS THEN
    PERFORM dblink_cancel_query('race_a');
    PERFORM dblink_cancel_query('race_b');
    PERFORM dblink_disconnect('race_a');
    PERFORM dblink_disconnect('race_b');
    PERFORM dblink_connect('race_a', v_conn);
    PERFORM dblink_exec('race_a', v_cleanup);
    PERFORM dblink_disconnect('race_a');
    RAISE;
  END;

  PERFORM dblink_exec('race_a', v_cleanup);
  PERFORM dblink_disconnect('race_a');
  PERFORM dblink_disconnect('race_b');

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;
