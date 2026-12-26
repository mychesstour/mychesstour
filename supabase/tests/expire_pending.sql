-- =============================================================================
-- DB regression test for expire_stale_pending_payments (#1112):
--   E1  scoped to one registration, it expires that registration's whole
--       cart once the hold has lapsed: every registration on the attempt
--       becomes cancelled with reason payment_expired and a cancelled_at,
--       and the ids come back; the attempt and its lines stay as they were
--   E2  a hold inside its due_at, a confirmed registration and other
--       tournaments' or players' registrations are left alone; unscoped it
--       sweeps every lapsed hold
--   E3  a late paid webhook still confirms an expired cart and clears its
--       cancellation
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

DO $$
DECLARE
  v_org     uuid := test.organization('EP ORG');
  v_a       uuid;
  v_b       uuid;
  v_t       uuid;
  v_other   uuid;
  v_res_a   jsonb;
  v_res_b   jsonb;
  v_res_o   jsonb;
  v_attempt uuid;
  v_ids     uuid[];
  v_reg     registrations;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_a := pg_temp.family('ep-a@test.local');
  v_b := pg_temp.family('ep-b@test.local');
  v_t := pg_temp.tournament(v_org, 'EP OPEN', 3000);
  v_other := pg_temp.tournament(v_org, 'EP OTHER', 3000);

  -- ===== E1: one registration expires its cart =============================
  v_res_a := pg_temp.checkout(v_a, v_t, test.player_of(v_a), pg_temp.dependent_of(v_a));
  v_attempt := (v_res_a->>'checkout_attempt_id')::uuid;
  v_res_b := pg_temp.checkout(v_b, v_t, test.player_of(v_b));
  v_res_o := pg_temp.checkout(v_a, v_other, test.player_of(v_a));
  PERFORM pg_temp.lapse(v_attempt);
  PERFORM pg_temp.lapse((v_res_o->>'checkout_attempt_id')::uuid);

  SELECT array_agg(registration_id ORDER BY registration_id) INTO v_ids
  FROM expire_stale_pending_payments(p_registration_id => (v_res_a->'items'->0->>'registration_id')::uuid);
  IF v_ids IS DISTINCT FROM (SELECT array_agg(registration_id ORDER BY registration_id)
                             FROM payments WHERE checkout_attempt_id = v_attempt) THEN
    RAISE EXCEPTION 'E1 FAIL: expected both of the cart''s registrations back, got %', v_ids;
  END IF;
  FOR v_reg IN SELECT r.* FROM registrations r JOIN payments p ON p.id = r.current_payment_id
               WHERE p.checkout_attempt_id = v_attempt LOOP
    IF v_reg.status <> 'cancelled' OR v_reg.cancellation_reason <> 'payment_expired'
       OR v_reg.cancelled_at IS NULL THEN
      RAISE EXCEPTION 'E1 FAIL: registration % is % / % / %', v_reg.id, v_reg.status,
        v_reg.cancellation_reason, v_reg.cancelled_at;
    END IF;
  END LOOP;
  IF (SELECT status FROM checkout_attempts WHERE id = v_attempt) <> 'pending' THEN
    RAISE EXCEPTION 'E1 FAIL: the attempt should stay pending so a late payment can land';
  END IF;
  RAISE NOTICE 'E1 PASS — a lapsed cart expires as a whole; its attempt stays pending';

  -- ===== E2: what it leaves alone ==========================================
  IF (SELECT status FROM registrations WHERE player_id = test.player_of(v_b) AND tournament_id = v_t) <> 'pending_payment'
     OR (SELECT status FROM registrations WHERE player_id = test.player_of(v_a) AND tournament_id = v_other) <> 'pending_payment' THEN
    RAISE EXCEPTION 'E2 FAIL: a registration-scoped sweep touched another cart';
  END IF;
  IF EXISTS (SELECT 1 FROM expire_stale_pending_payments(p_tournament_id => v_t)) THEN
    RAISE EXCEPTION 'E2 FAIL: a live hold was expired';
  END IF;
  IF EXISTS (SELECT 1 FROM expire_stale_pending_payments(p_player_id => test.player_of(v_b))) THEN
    RAISE EXCEPTION 'E2 FAIL: player-scoped sweep expired a live hold';
  END IF;
  SELECT array_agg(registration_id) INTO v_ids FROM expire_stale_pending_payments();
  IF v_ids IS DISTINCT FROM ARRAY[(v_res_o->'items'->0->>'registration_id')::uuid] THEN
    RAISE EXCEPTION 'E2 FAIL: the unscoped sweep should expire only the other tournament''s lapsed hold, got %', v_ids;
  END IF;
  RAISE NOTICE 'E2 PASS — live holds and other carts are left alone; unscoped it sweeps every lapsed hold';

  -- ===== E3: a late payment rescues the cart ===============================
  PERFORM settle_checkout_attempt(v_attempt, true, 6000, 'fpx_b2c');
  IF EXISTS (SELECT 1 FROM registrations r JOIN payments p ON p.id = r.current_payment_id
             WHERE p.checkout_attempt_id = v_attempt
               AND (r.status <> 'confirmed' OR r.cancellation_reason IS NOT NULL OR r.cancelled_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'E3 FAIL: a late paid webhook should confirm the expired cart and clear its cancellation';
  END IF;
  RAISE NOTICE 'E3 PASS — a late payment confirms an expired cart';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
