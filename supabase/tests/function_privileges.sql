-- =============================================================================
-- Regression test for EXECUTE privileges on SECURITY DEFINER functions.
--
-- Postgres grants EXECUTE on new functions to PUBLIC, and Supabase grants it to
-- anon and authenticated too, so with the public schema exposed every function
-- is reachable as POST /rest/v1/rpc/<name>. A SECURITY DEFINER function that
-- trusts its arguments (org id, actor id, payment id) is then a way around the
-- API route's permission checks. See the EXECUTE PRIVILEGES blocks at the end of
-- 003_functions_triggers.sql and 006_payment_functions.sql.
--
-- Covers:
--   P1  every server-only function exists and is executable by service_role
--   P2  no SECURITY DEFINER function in public is executable by anon or
--       authenticated unless it is on the client-callable allowlist. This is
--       the guard for FUTURE functions: add a new definer function without
--       revoking EXECUTE and this fails until it is revoked or allowlisted.
--   P3  the allowlisted helpers are still executable by authenticated, so a
--       blanket revoke cannot silently break RLS policies
--   P4  actually calling a server-only function as anon or authenticated is
--       refused with insufficient_privilege (42501), before any body runs
--   P5  every function in public pins search_path (#952)
--   P6  no client-callable function takes a user id: the permission helpers
--       check the caller only, and server code that checks another user calls
--       the *_for_user variants (#952)
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs and creates nothing. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via
-- NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  -- Called only through supabaseAdmin. Keep in sync with the REVOKE blocks.
  v_server_only text[] := ARRAY[
    'set_organization_bank_account',
    'record_sensitive_data_consent',
    'create_organization_application',
    'resubmit_organization_application',
    'set_organization_registered_name',
    'assert_org_name_available',
    'assert_org_entity_documents',
    'review_organization_application',
    'review_tournament_cancellation',
    'assert_tournament_capacity',
    'count_taken_seats',
    'create_registration_with_payment',
    'start_new_payment_attempt',
    'self_managed_minor',
    'assert_participant_not_self_managed_minor',
    'assert_payer_acts_for',
    'create_helper_invitation',
    'accept_helper_invitation',
    'decline_helper_invitation',
    'revoke_helper_invitation',
    'end_helper_guardianship',
    'create_dependent',
    'revoke_dependent',
    'create_account_claim',
    'cancel_account_claim',
    'link_claimed_account',
    'settle_registration_payment',
    'start_checkout',
    'settle_checkout_attempt',
    'expire_stale_pending_payments',
    'list_unfired_cancellation_refunds',
    'review_tournament_reschedule',
    'choose_reschedule_option',
    'replace_tournament_schedule',
    'settle_refund',
    'claim_refund_fire',
    'list_stuck_refunds',
    'settle_bank_account_verification',
    'review_bank_account_name',
    'payout_recipient_problem',
    'nominate_payout_beneficiary',
    'accept_payout_nomination',
    'decline_payout_nomination',
    'create_organization_invitation',
    'accept_organization_invitation',
    'decline_organization_invitation',
    'accept_organization_invitation_by_id',
    'decline_organization_invitation_by_id',
    'revoke_organization_invitation',
    'available_payout_cents',
    'tournament_payout_block_reason',
    'queue_payout',
    'settle_payout',
    'list_organization_payout_overview',
    'list_pending_payout_nominations',
    'list_admin_payout_candidates',
    'list_payable_tournaments',
    'withdraw_prize_award',
    'prize_payees',
    'minor_guardianship_aged_out',
    'claim_guardianship_age_out_notices',
    'end_aged_out_minor_guardianships',
    'anonymise_user_audit_logs',
    'schedule_commission_change',
    'cancel_commission_change',
    'record_tournament_winner',
    'remove_tournament_winner',
    'tournaments_awaiting_winners',
    'claim_winner_reminders',
    'prize_returns_in_flight_cents',
    'prize_pool_returnable',
    'queue_prize_pool_return',
    'list_prize_pool_return_candidates',
    'list_unfired_prize_returns',
    'claim_prize_return_fire',
    'book_prize_return',
    'settle_prize_return',
    'record_manual_prize_return',
    'list_prize_returns',
    'claim_funding_reminder',
    'cancel_unfunded_tournament',
    'record_out_of_band_refund',
    'prize_funding_charged_back_cents',
    'record_chargeback',
    'record_chargeback_reversal',
    'close_chargeback',
    'record_payout_adjustment',
    'list_chargebacks',
    'has_global_permission_for_user',
    'has_org_permission_for_user'
  ];
  -- SECURITY DEFINER functions clients may call. Adding to this list is a
  -- security decision: the function must check the caller itself or expose
  -- nothing sensitive.
  v_client_callable text[] := ARRAY[
    'app_user_id',
    'can_act_for',
    'has_global_permission',
    'has_org_permission',
    'is_org_member',
    'get_participant_counts'
  ];
  v_name    text;
  v_role    text;
  v_oid     oid;
  v_leaks   text;
BEGIN
  -- P1 ---------------------------------------------------------------------
  FOREACH v_name IN ARRAY v_server_only LOOP
    SELECT p.oid INTO v_oid
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = v_name;

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'P1 FAIL: function % not found (renamed? update this test and the REVOKE block)', v_name;
    END IF;
    IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'P1 FAIL: service_role cannot execute % — the API routes would break', v_name;
    END IF;
  END LOOP;
  RAISE NOTICE 'P1 PASS — % server-only functions exist and service_role can execute them',
    array_length(v_server_only, 1);

  -- P2 ---------------------------------------------------------------------
  SELECT string_agg(format('%s (%s)', p.oid::regprocedure, r.role), ', ')
    INTO v_leaks
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND p.prorettype <> 'trigger'::regtype   -- not callable via RPC anyway
      AND p.proname <> ALL (v_client_callable)
      AND has_function_privilege(r.role, p.oid, 'EXECUTE');

  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'P2 FAIL: SECURITY DEFINER functions executable by clients: %. Revoke EXECUTE (see 003 EXECUTE PRIVILEGES) or, if clients must call it, add it to v_client_callable with a reason.', v_leaks;
  END IF;
  RAISE NOTICE 'P2 PASS — no SECURITY DEFINER function outside the allowlist is client-executable';

  -- P3 ---------------------------------------------------------------------
  FOREACH v_name IN ARRAY v_client_callable LOOP
    FOR v_oid IN
      SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = v_name
    LOOP
      IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'P3 FAIL: authenticated cannot execute % — RLS / permission checks depend on it',
          v_oid::regprocedure;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'P3 PASS — client-callable helpers still executable by authenticated';

  -- P4 ---------------------------------------------------------------------
  -- The privilege check happens before the body runs, so NULL arguments are
  -- enough: reaching the body at all is the failure.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM set_organization_bank_account(NULL, NULL, NULL, NULL, NULL);
      RAISE EXCEPTION 'P4 FAIL: % could call set_organization_bank_account', v_role;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM settle_registration_payment(NULL, true);
      RAISE EXCEPTION 'P4 FAIL: % could call settle_registration_payment', v_role;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM review_organization_application(NULL, NULL, 'approve', NULL);
      RAISE EXCEPTION 'P4 FAIL: % could call review_organization_application', v_role;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    -- The failed subtransactions already undid SET LOCAL ROLE; this makes the
    -- next iteration independent of that detail.
    RESET ROLE;
  END LOOP;
  RAISE NOTICE 'P4 PASS — anon and authenticated get 42501 calling server-only functions';

  -- P5 ---------------------------------------------------------------------
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_leaks
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                       WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                         AND d.deptype = 'e')
      AND NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) AS c(setting)
                       WHERE c.setting LIKE 'search_path=%');
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'P5 FAIL: functions without a pinned search_path: %. Add SET search_path = public.', v_leaks;
  END IF;
  RAISE NOTICE 'P5 PASS — every public function pins search_path';

  -- P6 ---------------------------------------------------------------------
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    INTO v_leaks
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
           OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
      AND p.proargnames && ARRAY['p_user_id', 'p_admin_id', 'p_actor_id']::text[]
      -- can_act_for's argument is the player the caller acts for; the caller
      -- is still app_user_id().
      AND p.proname <> 'can_act_for';
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'P6 FAIL: client-callable functions that take a user id: %. Check app_user_id() instead.', v_leaks;
  END IF;
  IF has_function_privilege('authenticated', 'has_global_permission_for_user(uuid, varchar)', 'EXECUTE')
     OR has_function_privilege('anon', 'has_org_permission_for_user(uuid, uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'P6 FAIL: a *_for_user permission variant is client-executable';
  END IF;
  RAISE NOTICE 'P6 PASS — client-callable helpers check the caller only';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
