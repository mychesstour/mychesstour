-- =============================================================================
-- Concurrency test: two approvals of one registration number at the same moment,
-- in two real sessions (#1174). The second has to wait for the first, then be
-- refused with REGISTRATION_NUMBER_TAKEN.
--
-- HOW TO RUN: as tournament_capacity_floor_race.sql, whose connection setting it
-- shares. It COMMITS its fixtures and soft-deletes them at the end, pass or fail,
-- so run it against a local or throwaway database, not production.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS dblink;

DO $$
DECLARE
  v_conn text := COALESCE(
    NULLIF(current_setting('capacity_race.conninfo', true), ''),
    'dbname=' || current_database()
  );
  v_tag     text := substr(md5(random()::text), 1, 8);
  v_admin   uuid;
  v_orgs    uuid[];
  v_err     text;
  v_count   integer;
  v_cleanup text := $q$
    UPDATE organizations SET deleted_at = now() WHERE name LIKE 'NUMBER RACE ' || %1$L || '%%';
    DELETE FROM auth.users WHERE email LIKE 'number-race-' || %1$L || '-%%';
  $q$;
BEGIN
  PERFORM dblink_connect('race_a', v_conn);
  PERFORM dblink_connect('race_b', v_conn);

  BEGIN
    SELECT id INTO v_admin FROM dblink('race_a', format(
      'SELECT test.admin(%L)', 'number-race-' || v_tag || '-admin@test.local')) AS r(id uuid);

    SELECT array_agg(id) INTO v_orgs FROM dblink('race_a', format(
      $q$SELECT (create_organization_application(
             p_created_by          => u.id,
             p_name                => 'NUMBER RACE ' || %1$L || ' ' || u.i,
             p_email               => 'org@test.local',
             p_entity_type         => 'society',
             p_registered_name     => 'Race Registered',
             p_agreement_version   => current_organizer_agreement_version(),
             p_documents           => jsonb_build_array(jsonb_build_object(
               'storage_path', 'users/' || u.id || '/org-kyb/a.pdf', 'original_filename', 'a.pdf')),
             p_registration_number => 'RACE-' || %1$L
           )->>'id')::uuid
         FROM (SELECT i, test.account(format('number-race-%%s-%%s@test.local', %1$L, i), 'P' || i, 'T') AS id
               FROM generate_series(1, 2) AS i) u$q$, v_tag)) AS r(id uuid);

    PERFORM dblink_exec('race_a', 'BEGIN');
    PERFORM * FROM dblink('race_a', format(
      'SELECT review_organization_application(%L, %L, ''approve'', NULL)::text', v_orgs[1], v_admin)) AS r(res text);

    PERFORM dblink_send_query('race_b', format(
      'SELECT review_organization_application(%L, %L, ''approve'', NULL)::text', v_orgs[2], v_admin));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R1 FAIL: the second approval did not wait for the first';
    END IF;
    PERFORM dblink_exec('race_a', 'COMMIT');

    BEGIN
      PERFORM * FROM dblink_get_result('race_b') AS r(res text);
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    PERFORM * FROM dblink_get_result('race_b', false) AS r(res text);

    IF v_err IS NULL OR v_err NOT LIKE '%REGISTRATION_NUMBER_TAKEN%' THEN
      RAISE EXCEPTION 'R1 FAIL: the second approval got %', COALESCE(v_err, 'through');
    END IF;
    SELECT n INTO v_count FROM dblink('race_a', format(
      'SELECT count(*)::integer FROM organizations WHERE id = ANY (%L::uuid[]) AND approved_at IS NOT NULL',
      v_orgs)) AS r(n integer);
    IF v_count <> 1 THEN RAISE EXCEPTION 'R1 FAIL: % organizations approved', v_count; END IF;
    RAISE NOTICE 'R1 PASS — the second approval waits, then finds the number taken';

  EXCEPTION WHEN OTHERS THEN
    PERFORM dblink_cancel_query('race_b');
    PERFORM dblink_disconnect('race_b');
    PERFORM dblink_disconnect('race_a');
    PERFORM dblink_connect('race_a', v_conn);
    PERFORM dblink_exec('race_a', format(v_cleanup, v_tag));
    PERFORM dblink_disconnect('race_a');
    RAISE;
  END;

  PERFORM dblink_exec('race_a', format(v_cleanup, v_tag));
  PERFORM dblink_disconnect('race_b');
  PERFORM dblink_disconnect('race_a');

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;
