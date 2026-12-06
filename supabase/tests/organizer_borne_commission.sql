-- =============================================================================
-- DB regression test for the organizer-borne 8% commission (#851):
--   * the tournaments defaults (commission_rate 8, organizer_commission_pct 10)
--   * what create_registration_with_payment charges under them: the entry fee,
--     with MCT's commission rounded down to the sen
--   * guard_organizer_borne_commission refusing any commission passed to the
--     player, while a tournament that kept its old terms stays editable
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. The whole thing runs inside a transaction that
-- ROLLBACKs at the end, so it builds throwaway fixtures and persists NOTHING.
-- A failing assertion RAISEs an exception (and rolls back); on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.new_tournament(p_org uuid, p_name text, p_fee integer) RETURNS uuid
LANGUAGE sql AS $$
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format, time_control, entry_fees, max_participants, status
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    '{"type":"classical","rounds":9,"system":"swiss"}',
    '{"base_minutes":90,"increment_seconds":30}',
    jsonb_build_object('standard', jsonb_build_object('amount_cents', p_fee)),
    100, 'published'
  ) RETURNING id;
$$;

DO $$
DECLARE
  v_org    uuid;
  v_user_a uuid;
  v_user_b uuid;
  v_t      uuid;
  v_old    uuid;
  v_res    jsonb;
  v_pay    payments;
  v_case   record;
BEGIN
  INSERT INTO organizations (name) VALUES ('COMMISSION ORG') RETURNING id INTO v_org;
  INSERT INTO users (email, first_name, last_name) VALUES ('commission-a@test.local','A','T') RETURNING id INTO v_user_a;
  INSERT INTO users (email, first_name, last_name) VALUES ('commission-b@test.local','B','T') RETURNING id INTO v_user_b;

  -- ===== C1: a new tournament is 8%, all of it borne by the organizer =======
  v_t := pg_temp.new_tournament(v_org, 'COMMISSION T1', 10000);
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t) <> 8
     OR (SELECT organizer_commission_pct FROM tournaments WHERE id = v_t) <> 10 THEN
    RAISE EXCEPTION 'C1 FAIL: defaults are %/% (expected 8/10)',
      (SELECT commission_rate FROM tournaments WHERE id = v_t),
      (SELECT organizer_commission_pct FROM tournaments WHERE id = v_t);
  END IF;
  RAISE NOTICE 'C1 PASS — new tournaments default to an organizer-borne 8%%';

  -- ===== C2: the player pays the entry fee; MCT's 8% rounds down ============
  FOR v_case IN
    SELECT * FROM (VALUES
      (10000, 800, 9200),
      (2501,  200, 2301),
      (2200,  176, 2024)
    ) AS c(fee, platform_fee, net)
  LOOP
    v_t := pg_temp.new_tournament(v_org, 'COMMISSION FEE ' || v_case.fee, v_case.fee);
    v_res := create_registration_with_payment(v_user_a, v_t, 'standard', v_case.fee);
    SELECT * INTO v_pay FROM payments WHERE id = (v_res->>'payment_id')::uuid;
    IF v_pay.gross_amount_cents <> v_case.fee
       OR v_pay.platform_fee_cents <> v_case.platform_fee
       OR v_pay.organizer_commission_cents <> v_case.platform_fee
       OR v_pay.player_commission_cents <> 0
       OR v_pay.net_amount_cents <> v_case.net THEN
      RAISE EXCEPTION 'C2 FAIL (fee %): got gross % / fee % / organizer % / player % / net % (expected % / % / % / 0 / %)',
        v_case.fee, v_pay.gross_amount_cents, v_pay.platform_fee_cents,
        v_pay.organizer_commission_cents, v_pay.player_commission_cents, v_pay.net_amount_cents,
        v_case.fee, v_case.platform_fee, v_case.platform_fee, v_case.net;
    END IF;
    PERFORM settle_registration_payment(v_pay.id, true, v_case.fee);
    IF (SELECT status FROM registrations WHERE id = v_pay.registration_id) <> 'confirmed' THEN
      RAISE EXCEPTION 'C2 FAIL (fee %): paying the entry fee did not confirm the registration', v_case.fee;
    END IF;
  END LOOP;
  RAISE NOTICE 'C2 PASS — RM100, RM25.01 and RM22.00 charge the entry fee, commission floored to the sen';

  -- ===== C3: a new tournament cannot pass commission to the player ==========
  BEGIN
    INSERT INTO tournaments (
      organization_id, name, venue_name, venue_state, venue_address,
      start_date, end_date, registration_deadline,
      format, time_control, entry_fees, max_participants, status, organizer_commission_pct
    ) VALUES (
      v_org, 'COMMISSION PASSED ON', 'Venue', 'Selangor', 'Address',
      current_date + 30, current_date + 31, now() + interval '20 days',
      '{"type":"classical"}', '{"base_minutes":90}', '{"standard": {"amount_cents": 10000}}',
      100, 'draft', 0
    );
    RAISE EXCEPTION 'C3 FAIL: a tournament passing the commission to players was created';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'organizer_commission_pct must be 10%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C3 PASS — inserting organizer_commission_pct 0 is refused (23514)';

  -- ===== C4: nor can an existing one start to; the rate itself may change ===
  v_t := pg_temp.new_tournament(v_org, 'COMMISSION T4', 10000);
  BEGIN
    UPDATE tournaments SET organizer_commission_pct = 5 WHERE id = v_t;
    RAISE EXCEPTION 'C4 FAIL: a tournament was changed to split the commission';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  UPDATE tournaments SET commission_rate = 7, organizer_commission_pct = 10 WHERE id = v_t;
  IF (SELECT commission_rate FROM tournaments WHERE id = v_t) <> 7 THEN
    RAISE EXCEPTION 'C4 FAIL: the rate change did not land';
  END IF;
  RAISE NOTICE 'C4 PASS — a split is refused; the rate and an unchanged share are writable';

  -- ===== C5: a tournament on its old terms stays writable ===================
  -- Built as staging's paid tournaments were before #851: player-borne, with a
  -- paid registration.
  ALTER TABLE tournaments DISABLE TRIGGER guard_organizer_borne_commission;
  v_old := pg_temp.new_tournament(v_org, 'COMMISSION OLD TERMS', 10000);
  UPDATE tournaments SET commission_rate = 10, organizer_commission_pct = 0 WHERE id = v_old;
  ALTER TABLE tournaments ENABLE TRIGGER guard_organizer_borne_commission;

  v_res := create_registration_with_payment(v_user_b, v_old, 'standard', 10000);
  SELECT * INTO v_pay FROM payments WHERE id = (v_res->>'payment_id')::uuid;
  IF v_pay.gross_amount_cents <> 11000 OR v_pay.player_commission_cents <> 1000 THEN
    RAISE EXCEPTION 'C5 FAIL: old terms not honoured: gross % player %',
      v_pay.gross_amount_cents, v_pay.player_commission_cents;
  END IF;
  PERFORM settle_registration_payment(v_pay.id, true, 11000);

  UPDATE tournaments
    SET description = 'Now with parking',
        registration_closed_at = now() - interval '1 minute'
    WHERE id = v_old;
  UPDATE tournaments SET organizer_commission_pct = 0 WHERE id = v_old;
  BEGIN
    UPDATE tournaments SET organizer_commission_pct = 3 WHERE id = v_old;
    RAISE EXCEPTION 'C5 FAIL: an old-terms tournament moved to a different split';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  RAISE NOTICE 'C5 PASS — old terms are charged as before, and the row stays editable';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
