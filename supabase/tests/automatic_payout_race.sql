-- =============================================================================
-- Concurrency test for automatic payout top-ups (#915, in
-- 006_payment_functions.sql): the daily sweep and an admin
-- queueing an automatic payout for the same tournament at the same time, in two
-- real sessions, after an earlier automatic payout was paid.
--
-- A tournament may now have several automatic payouts over time, so the only
-- thing stopping two being sent at once is queue_payout: it locks the
-- tournament row, returns NULL while an automatic payout is in progress, and
-- uniq_automatic_payout_per_tournament (payouts in progress only) is the last
-- line of defence. supabase/tests/automatic_payout_top_ups.sql runs the calls
-- one after the other; this runs them at once.
--
-- Covers:
--   R1  the second call waits for the first one's open transaction, then sees
--       its payout in progress and returns NULL: one top-up, never two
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
  v_player  uuid;
  v_first   uuid;
  v_a       uuid;
  v_b       uuid;
  v_live    integer;
  v_tag     text := substr(md5(random()::text), 1, 8);
  v_cleanup text := $q$
    DELETE FROM payouts           WHERE tournament_id = %1$L;
    UPDATE registrations SET current_payment_id = NULL WHERE tournament_id = %1$L;
    DELETE FROM payments          WHERE tournament_id = %1$L;
    DELETE FROM checkout_attempts WHERE tournament_id = %1$L;
    DELETE FROM registrations     WHERE tournament_id = %1$L;
    DELETE FROM tournaments       WHERE id = %1$L;
    DELETE FROM organization_bank_accounts WHERE organization_id = %2$L;
    DELETE FROM users             WHERE email LIKE 'payout-race-' || %3$L || '-%%';
    UPDATE organizations SET deleted_at = now() WHERE id = %2$L;
  $q$;
BEGIN
  PERFORM dblink_connect('race_a', v_conn);
  PERFORM dblink_connect('race_b', v_conn);

  BEGIN
    SELECT id INTO v_org FROM dblink('race_a', format(
      $q$INSERT INTO organizations (name, email, entity_type, agreement_version, agreement_accepted_at, approval_status, registration_number, reviewed_at)
         VALUES (%L, %L, 'company', current_organizer_agreement_version(), now(), 'approved', 'TEST-REG-1', now()) RETURNING id$q$,
      'PAYOUT RACE ORG ' || v_tag, 'payout-race-' || v_tag || '@test.local')
    ) AS r(id uuid);
    PERFORM dblink_exec('race_a', format(
      $q$INSERT INTO organization_bank_accounts (organization_id, bank_name, bank_code, account_holder,
           account_number, status, chip_bank_account_id, verified_at)
         VALUES (%L, 'Maybank', 'MBBEMYKL', 'Race', '5141' || floor(random() * 1e8)::bigint, 'verified',
                 990000 + floor(random() * 9999)::int, now())$q$, v_org));

    SELECT id INTO v_player FROM dblink('race_a', format(
      $q$INSERT INTO users (email, first_name, last_name) VALUES (%L, 'P', 'R') RETURNING id$q$,
      'payout-race-' || v_tag || '-player@test.local')
    ) AS r(id uuid);

    SELECT id INTO v_t FROM dblink('race_a', format(
      $q$INSERT INTO tournaments (
           organization_id, name, venue_name, venue_state, venue_address, timezone,
           start_date, end_date, registration_deadline,
           format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
         ) VALUES (
           %L, 'PAYOUT RACE T', 'Venue', 'Selangor', 'Address', 'Asia/Kuala_Lumpur',
           current_date - 11, current_date - 10, (current_date - 12)::timestamptz,
           'classical', 5, 'swiss', 90, 0, '{"standard": {"amount_cents": 10000}}', 100, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 12)::timestamptz) - interval '1 day'), ((current_date - 12)::timestamptz)
         ) RETURNING id$q$, v_org)
    ) AS r(id uuid);

    PERFORM dblink_exec('race_a', format(
      $q$WITH reg AS (
           INSERT INTO registrations (user_id, tournament_id, fee_tier, status, confirmed_at)
           VALUES (%1$L, %2$L, 'standard', 'confirmed', now()) RETURNING id
         ), attempt AS (
           INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
           VALUES (%2$L, %1$L, 10000, now() + interval '10 minutes') RETURNING id
         ), pay AS (
           INSERT INTO payments (type, tournament_id, registration_id, user_id, organization_id,
                                 gross_amount_cents, platform_fee_cents, net_amount_cents,
                                 status, paid_at, checkout_attempt_id, fee_tier)
           SELECT 'registration', %2$L, reg.id, %1$L, %3$L, 10000, 800, 9200, 'paid', now(), attempt.id, 'standard'
           FROM reg, attempt RETURNING id, registration_id
         )
         UPDATE registrations SET current_payment_id = pay.id FROM pay WHERE registrations.id = pay.registration_id$q$,
      v_player, v_t, v_org));

    SELECT id INTO v_first FROM dblink('race_a', format(
      $q$SELECT queue_payout(%L, 'automatic', 4000, NULL)$q$, v_t)) AS r(id uuid);
    PERFORM * FROM dblink('race_a', format(
      $q$SELECT settle_payout(%L, %s, true, 4000, NULL, NULL)::text$q$,
      v_first, 9150000 + floor(random() * 9999)::int)) AS r(res text);

    -- ===== R1: the sweep and an admin top up at once =========================
    PERFORM dblink_exec('race_a', 'BEGIN');
    SELECT id INTO v_a FROM dblink('race_a', format(
      $q$SELECT queue_payout(%L, 'automatic', NULL, NULL)$q$, v_t)) AS r(id uuid);
    IF v_a IS NULL THEN
      RAISE EXCEPTION 'R1 FAIL: the first top-up was not queued';
    END IF;

    PERFORM dblink_send_query('race_b', format(
      $q$SELECT queue_payout(%L, 'automatic', NULL, NULL)$q$, v_t));
    PERFORM pg_sleep(0.5);
    IF dblink_is_busy('race_b') = 0 THEN
      RAISE EXCEPTION 'R1 FAIL: the second call did not wait for the first';
    END IF;

    PERFORM dblink_exec('race_a', 'COMMIT');
    SELECT id INTO v_b FROM dblink_get_result('race_b') AS r(id uuid);
    PERFORM * FROM dblink_get_result('race_b', false) AS r(id uuid);

    IF v_b IS NOT NULL THEN
      RAISE EXCEPTION 'R1 FAIL: two top-ups were queued at once (% and %)', v_a, v_b;
    END IF;
    SELECT n INTO v_live FROM dblink('race_a', format(
      $q$SELECT count(*)::int FROM payouts
         WHERE tournament_id = %L AND kind = 'automatic' AND status IN ('pending', 'processing')$q$, v_t)
    ) AS r(n integer);
    IF v_live <> 1 THEN
      RAISE EXCEPTION 'R1 FAIL: % automatic payouts in progress (expected 1)', v_live;
    END IF;
    RAISE NOTICE 'R1 PASS — a concurrent top-up waits on the tournament lock, then sees the first in progress';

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
