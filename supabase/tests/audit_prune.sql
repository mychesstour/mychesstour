-- =============================================================================
-- DB regression test for prune_audit_logs' payment rules (#1112):
--   P1  a never-paid registration's history goes once it is past 1 year and
--       its tournament's registration has closed; a dry run counts it and
--       deletes nothing
--   P2  a confirmed registration, paid or free, keeps its history past 1
--       year, even after it is withdrawn or cancelled with a refund; so does a never-paid one whose tournament is still open
--   P3  payments, checkout_attempts and confirmed registrations' history stays 6
--       years on and goes after 7
--   P4  p_dry_run and p_limit are required
-- The retention table and the other tables' policies are covered by
-- audit_log_retention.sql.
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

CREATE FUNCTION pg_temp.history(p_registration uuid) RETURNS integer
LANGUAGE sql AS $$
  SELECT count(*)::integer FROM audit_logs
  WHERE table_name = 'registrations' AND record_id = p_registration::text;
$$;

DO $$
DECLARE
  v_org        uuid := test.organization('AP ORG');
  v_a          uuid;
  v_b          uuid;
  v_old        uuid;
  v_recent     uuid;
  v_res        jsonb;
  v_expired    uuid;
  v_withdrawn  uuid;
  v_confirmed  uuid;
  v_recent_reg uuid;
  v_free_t     uuid;
  v_free       uuid;
  v_refunded   uuid;
  v_paid       uuid;
  v_row        record;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_a := pg_temp.family('ap-a@test.local');
  v_b := pg_temp.family('ap-b@test.local');
  v_old := pg_temp.tournament(v_org, 'AP OLD', 3000);
  v_recent := pg_temp.tournament(v_org, 'AP RECENT', 3000);

  v_res := pg_temp.checkout(v_a, v_old, test.player_of(v_a));
  v_expired := (v_res->'items'->0->>'registration_id')::uuid;
  PERFORM pg_temp.lapse((v_res->>'checkout_attempt_id')::uuid);
  PERFORM expire_stale_pending_payments(p_registration_id => v_expired);

  v_res := pg_temp.checkout(v_b, v_old, test.player_of(v_b), pg_temp.dependent_of(v_b));
  v_paid := (v_res->>'checkout_attempt_id')::uuid;
  PERFORM settle_checkout_attempt(v_paid, true, 6000, 'fpx_b2c');
  v_withdrawn := (v_res->'items'->0->>'registration_id')::uuid;
  v_confirmed := (v_res->'items'->1->>'registration_id')::uuid;
  UPDATE registrations SET status = 'withdrawn', cancelled_at = now() WHERE id = v_withdrawn;

  v_res := pg_temp.checkout(v_a, v_recent, pg_temp.dependent_of(v_a));
  v_recent_reg := (v_res->'items'->0->>'registration_id')::uuid;
  PERFORM pg_temp.lapse((v_res->>'checkout_attempt_id')::uuid);
  PERFORM expire_stale_pending_payments(p_registration_id => v_recent_reg);

  v_free_t := pg_temp.tournament(v_org, 'AP FREE', 0);
  v_res := pg_temp.checkout(v_a, v_free_t, test.player_of(v_a));
  v_free := (v_res->'items'->0->>'registration_id')::uuid;
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, 0, NULL);
  IF (SELECT status FROM registrations WHERE id = v_free) <> 'confirmed' THEN
    RAISE EXCEPTION 'setup FAIL: the free entry is not confirmed';
  END IF;
  v_res := pg_temp.checkout(v_b, v_free_t, test.player_of(v_b));
  v_refunded := (v_res->'items'->0->>'registration_id')::uuid;
  PERFORM settle_checkout_attempt((v_res->>'checkout_attempt_id')::uuid, true, 0, NULL);
  UPDATE registrations SET status = 'cancelled', confirmed_at = NULL, cancelled_at = now(),
                           cancellation_reason = 'checkout_superseded'
  WHERE id = v_refunded;

  -- Age everything: AP OLD and AP FREE closed 60 days ago, AP RECENT is
  -- still open; every registration's history is 2 years old, and the money
  -- rows' 6 years.
  SET LOCAL session_replication_role = replica;
  UPDATE tournaments SET published_at = now() - interval '90 days',
                         registration_closed_at = now() - interval '60 days',
                         registration_deadline = now() - interval '60 days'
  WHERE id IN (v_old, v_free_t);
  SET LOCAL session_replication_role = origin;
  UPDATE audit_logs SET created_at = now() - interval '2 years'
  WHERE table_name = 'registrations'
    AND record_id IN (v_expired::text, v_withdrawn::text, v_confirmed::text, v_recent_reg::text, v_free::text, v_refunded::text);
  UPDATE audit_logs SET created_at = now() - interval '6 years'
  WHERE table_name IN ('payments', 'checkout_attempts');
  IF pg_temp.history(v_expired) = 0 OR pg_temp.history(v_withdrawn) = 0
     OR pg_temp.history(v_confirmed) = 0 OR pg_temp.history(v_recent_reg) = 0 OR pg_temp.history(v_free) = 0 THEN
    RAISE EXCEPTION 'setup FAIL: every registration should have history to prune';
  END IF;

  -- ===== P1: a never-paid registration's history goes ======================
  SELECT sum(eligible) AS eligible, sum(deleted) AS deleted INTO v_row
    FROM prune_audit_logs(true, 5000) WHERE audited_table = 'registrations';
  IF v_row.eligible <> pg_temp.history(v_expired) OR v_row.deleted <> 0 THEN
    RAISE EXCEPTION 'P1 FAIL: the dry run found % (expected %) and deleted %',
      v_row.eligible, pg_temp.history(v_expired), v_row.deleted;
  END IF;
  SELECT sum(deleted) AS deleted INTO v_row
    FROM prune_audit_logs(false, 5000) WHERE audited_table = 'registrations';
  IF pg_temp.history(v_expired) <> 0 OR v_row.deleted = 0 THEN
    RAISE EXCEPTION 'P1 FAIL: the never-paid registration still has % history rows', pg_temp.history(v_expired);
  END IF;
  RAISE NOTICE 'P1 PASS — a never-confirmed registration''s history goes after 1 year; a dry run only counts';

  -- ===== P2: paid history, and unpaid history still open, stays ============
  IF pg_temp.history(v_withdrawn) = 0 OR pg_temp.history(v_confirmed) = 0 OR pg_temp.history(v_recent_reg) = 0
     OR pg_temp.history(v_free) = 0 OR pg_temp.history(v_refunded) = 0 THEN
    RAISE EXCEPTION 'P2 FAIL: withdrawn % / confirmed % / still open % / free % / refunded % history rows left',
      pg_temp.history(v_withdrawn), pg_temp.history(v_confirmed), pg_temp.history(v_recent_reg),
      pg_temp.history(v_free), pg_temp.history(v_refunded);
  END IF;
  RAISE NOTICE 'P2 PASS — confirmed registrations, free or refunded ones too, and ones that can still pay keep their history';

  -- ===== P3: money history goes after 7 years, not before ==================
  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'payments')
     OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'checkout_attempts' AND record_id = v_paid::text) THEN
    RAISE EXCEPTION 'P3 FAIL: payments or checkout_attempts history was pruned';
  END IF;
  UPDATE audit_logs SET created_at = now() - interval '7 years 1 day'
  WHERE (table_name = 'checkout_attempts' AND record_id = v_paid::text)
     OR (table_name = 'payments' AND record_id IN (SELECT id::text FROM payments WHERE checkout_attempt_id = v_paid))
     OR (table_name = 'registrations' AND record_id IN (v_withdrawn::text, v_confirmed::text, v_free::text, v_refunded::text));
  PERFORM prune_audit_logs(false, 5000);
  IF pg_temp.history(v_withdrawn) <> 0 OR pg_temp.history(v_confirmed) <> 0
     OR pg_temp.history(v_free) <> 0 OR pg_temp.history(v_refunded) <> 0
     OR EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'checkout_attempts' AND record_id = v_paid::text)
     OR EXISTS (SELECT 1 FROM audit_logs WHERE table_name = 'payments'
                 AND record_id IN (SELECT id::text FROM payments WHERE checkout_attempt_id = v_paid)) THEN
    RAISE EXCEPTION 'P3 FAIL: money history over 7 years old was kept';
  END IF;
  RAISE NOTICE 'P3 PASS — money history stays 6 years on and goes after 7';

  -- ===== P4: required arguments ============================================
  PERFORM pg_temp.expect_error('P4 dry run',
    pg_temp.error_of('SELECT * FROM prune_audit_logs(NULL, 10)'), 'P0001%DRY_RUN_REQUIRED%');
  PERFORM pg_temp.expect_error('P4 limit',
    pg_temp.error_of('SELECT * FROM prune_audit_logs(true, 0)'), 'P0001%LIMIT_REQUIRED%');
  RAISE NOTICE 'P4 PASS — p_dry_run and p_limit are required';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
