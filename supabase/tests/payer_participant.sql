-- =============================================================================
-- Regression test: the payer and the participant are kept apart (#708).
--
-- registrations.player_id is the participant; the payer is the checkout
-- attempt's payer_user_id (payments.user_id until #1112).
-- Today the checkout passes the same person as both, but a guardian or helper
-- (#705) will pay for someone else, and a refund or a handover (#720) must
-- follow the money, not the seat.
--
-- Covers:
--   P1  create_registration_with_payment with a separate payer puts the
--       participant on the registration and the payer on the payment
--   P2  without p_payer_user_id the participant pays, as before
--   P3  start_new_payment_attempt books the new attempt to whoever retries,
--       and the superseded attempt keeps its own payer
--   P4  a settled refund is on a line whose attempt names the payer who
--       retried, so the money goes back to them
--   P5  the payer is only on the checkout attempt: payments has no user_id
--   P6  the admin's stuck-refunds list names the payer, who is owed the money
--
-- Since #714 a payer other than the participant needs an active guardianship
-- of them, so the fixtures give the guardian one. A player has one active
-- guardianship at most (#1087), so the retry in P3 is paid by the player.
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_org         uuid;
  v_tournament  uuid;
  v_player      uuid;
  v_guardian    uuid;
  v_helper      uuid;
  v_solo        uuid;
  v_res         jsonb;
  v_reg         uuid;
  v_pay         bigint;
  v_pay2        bigint;
  v_solo_reg    uuid;
  v_solo_pay    bigint;
  v_refund      integer;
  v_gross       integer;
  v_reg_user    uuid;
  v_pay_user    uuid;
  v_comment     text;
  v_kid         uuid;
  v_kid_reg     uuid;
  v_kid_pay     bigint;
  v_row         record;
BEGIN
  -- ---- fixtures -----------------------------------------------------------
  v_org := test.organization('PAYER ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  v_player := test.account('payer-player@test.local', 'Pat', 'Player');
  v_guardian := test.account('payer-guardian@test.local', 'Gail', 'Guardian');
  v_helper := test.account('payer-helper@test.local', 'Hal', 'Helper');
  v_solo := test.account('payer-solo@test.local', 'Sol', 'Solo');
  v_kid := test.dependent('Kit', 'Kid', (current_date - interval '10 years')::date);

  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship,
                             basis, authorisation_method)
  VALUES (v_guardian, test.pid(v_player), 'carer', 'authorised', 'guardian_attestation'),
    (v_guardian, v_kid, 'parent', 'minor', NULL);

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'PAYER T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss',
    90, 30,
    100, 'published', 't-' || gen_random_uuid(), LEAST(now(), (now() + interval '20 days') - interval '1 day'), (now() + interval '20 days')
  ) RETURNING id INTO v_tournament;

  -- ===== P1 ===============================================================
  v_res := test.create_registration_with_payment(test.pid(v_player), v_tournament, 'standard', 4000, p_payer_user_id => v_guardian);
  v_reg := (v_res->>'registration_id')::uuid;
  v_pay := (v_res->>'payment_id')::bigint;

  SELECT player_id INTO v_reg_user FROM registrations WHERE id = v_reg;
  SELECT user_id INTO v_pay_user FROM test.payment_lines WHERE id = v_pay;
  IF v_reg_user IS DISTINCT FROM test.pid(v_player) THEN
    RAISE EXCEPTION 'P1 FAIL: registration belongs to % (expected the participant %)', v_reg_user, v_player;
  END IF;
  IF v_pay_user IS DISTINCT FROM v_guardian THEN
    RAISE EXCEPTION 'P1 FAIL: payment belongs to % (expected the payer %)', v_pay_user, v_guardian;
  END IF;
  RAISE NOTICE 'P1 PASS — participant on the registration, payer on the payment';

  -- ===== P2 ===============================================================
  v_res := test.create_registration_with_payment(test.pid(v_solo), v_tournament, 'standard', 4000);
  v_solo_reg := (v_res->>'registration_id')::uuid;
  v_solo_pay := (v_res->>'payment_id')::bigint;

  SELECT player_id INTO v_reg_user FROM registrations WHERE id = v_solo_reg;
  SELECT user_id INTO v_pay_user FROM test.payment_lines WHERE id = v_solo_pay;
  IF v_reg_user IS DISTINCT FROM test.pid(v_solo) OR v_pay_user IS DISTINCT FROM v_solo THEN
    RAISE EXCEPTION 'P2 FAIL: registration % / payment % (expected both %)', v_reg_user, v_pay_user, v_solo;
  END IF;
  RAISE NOTICE 'P2 PASS — with no payer given, the participant pays';

  -- ===== P3 ===============================================================
  PERFORM test.settle_registration_payment(v_pay, false, NULL);
  v_res := test.start_new_payment_attempt(v_reg, 'standard', 4000, p_payer_user_id => v_player);
  v_pay2 := (v_res->>'payment_id')::bigint;

  SELECT user_id INTO v_pay_user FROM test.payment_lines WHERE id = v_pay2;
  IF v_pay_user IS DISTINCT FROM v_player THEN
    RAISE EXCEPTION 'P3 FAIL: retry payment belongs to % (expected the retrying payer %)', v_pay_user, v_player;
  END IF;
  SELECT user_id INTO v_pay_user FROM test.payment_lines WHERE id = v_pay;
  IF v_pay_user IS DISTINCT FROM v_guardian THEN
    RAISE EXCEPTION 'P3 FAIL: superseded payment now belongs to % (expected %)', v_pay_user, v_guardian;
  END IF;
  SELECT player_id INTO v_reg_user FROM registrations WHERE id = v_reg;
  IF v_reg_user IS DISTINCT FROM test.pid(v_player) THEN
    RAISE EXCEPTION 'P3 FAIL: registration moved to % (expected the participant %)', v_reg_user, v_player;
  END IF;
  RAISE NOTICE 'P3 PASS — a retry is paid by whoever retries';

  -- ===== P4 ===============================================================
  SELECT gross_amount_cents INTO v_gross FROM payments WHERE id = v_pay2;
  PERFORM test.settle_registration_payment(v_pay2, true, v_gross, 'fpx_b2c');

  INSERT INTO refunds (registration_id, payment_id, reason)
    VALUES (v_reg, (SELECT current_payment_id FROM registrations WHERE id = v_reg), 'tournament_cancelled')
    RETURNING id INTO v_refund;
  PERFORM settle_refund(test.checkout_refund(v_refund), 'chip-refund-payer', true);

  SELECT p.user_id INTO v_pay_user
  FROM refunds rf JOIN test.payment_lines p ON p.id = rf.payment_id
  JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id WHERE rf.id = v_refund AND cr.processed_at IS NOT NULL;
  IF v_pay_user IS DISTINCT FROM v_player THEN
    RAISE EXCEPTION 'P4 FAIL: the refunded line was paid by % (expected the payer %)', v_pay_user, v_player;
  END IF;
  RAISE NOTICE 'P4 PASS — the refund goes back to the payer';

  -- ===== P5 ===============================================================
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'payments'::regclass AND attname = 'user_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'checkout_attempts'::regclass AND attname = 'payer_user_id') THEN
    RAISE EXCEPTION 'P5 FAIL: the payer should be on checkout_attempts.payer_user_id only';
  END IF;
  RAISE NOTICE 'P5 PASS — the payer is on the checkout attempt only';

  -- ===== P6 ===============================================================
  v_res := test.create_registration_with_payment(v_kid, v_tournament, 'standard', 4000, p_payer_user_id => v_guardian);
  v_kid_reg := (v_res->>'registration_id')::uuid;
  v_kid_pay := (v_res->>'payment_id')::bigint;
  PERFORM test.settle_registration_payment(v_kid_pay, true, v_gross, 'fpx_b2c');

  INSERT INTO refunds (registration_id, payment_id, reason, created_at)
    VALUES (v_kid_reg, (SELECT current_payment_id FROM registrations WHERE id = v_kid_reg), 'tournament_cancelled', now() - interval '1 hour')
    RETURNING id INTO v_refund;

  SELECT * INTO v_row FROM list_stuck_refunds(interval '10 minutes') WHERE checkout_refund_id = test.checkout_refund(v_refund);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'P6 FAIL: the stuck refund is not listed';
  END IF;
  IF v_row.payer_email IS DISTINCT FROM 'payer-guardian@test.local'
     OR v_row.payer_name IS DISTINCT FROM 'Gail Guardian' THEN
    RAISE EXCEPTION 'P6 FAIL: stuck refund names % <%> (expected the payer Gail Guardian)',
      v_row.payer_name, v_row.payer_email;
  END IF;
  RAISE NOTICE 'P6 PASS — a stuck refund names the payer';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
