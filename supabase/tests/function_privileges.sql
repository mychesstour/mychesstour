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
--   P7  every trigger function deferred to commit is SECURITY DEFINER: it runs
--       as the role that commits, which for signup is Supabase Auth's own role
--       and can't read our tables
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
    'assert_org_name_available',
    'assert_org_entity_documents',
    'review_organization_application',
    'review_tournament_cancellation',
    'assert_tournament_capacity',
    'count_taken_seats',
    'self_managed_minor',
    'assert_participant_not_self_managed_minor',
    'assert_payer_acts_for',
    'create_helper_invitation',
    'accept_helper_invitation',
    'accept_account_handover',
    'start_account_handover',
    'account_deletion_blocker',
    'accounts_due_for_purge',
    'purge_account',
    'request_profile_claim',
    'approve_profile_claim',
    'reject_profile_claim',
    'decline_helper_invitation',
    'revoke_helper_invitation',
    'end_helper_guardianship',
    'create_dependent',
    'revoke_dependent',
    'start_checkout',
    'settle_checkout_attempt',
    'expire_stale_pending_payments',
    'list_unfired_cancellation_refunds',
    'review_tournament_reschedule',
    'choose_reschedule_options',
    'replace_tournament_entry_fees',
    'replace_tournament_prizes',
    'update_tournament',
    'replace_tournament_schedule',
    'settle_refund',
    'claim_refund_fire',
    'list_stuck_refunds',
    'settle_bank_account_verification',
    'review_bank_account_name',
    'payout_recipient_problem',
    'payout_failures_in_a_row',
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
    'list_admin_payout_candidates',
    'list_payable_tournaments',
    'minor_guardianship_aged_out',
    'claim_guardianship_age_out_notices',
    'end_aged_out_minor_guardianships',
    'purge_account_audit_logs',
    'claim_account_deletion_emails',
    'import_national_ratings',
    'verify_national_rating_ids',
    'registration_was_paid',
    'schedule_commission_change',
    'cancel_commission_change',
    'record_tournament_winner',
    'remove_tournament_winner',
    'tournaments_awaiting_winners',
    'claim_winner_entry_reminders',
    'close_started_tournament_requests',
    'claim_tournament_request_reminders',
    'record_out_of_band_refund',
    'record_chargeback',
    'record_chargeback_reversal',
    'close_chargeback',
    'record_payout_adjustment',
    'charged_back_registrations',
    'is_payment_charged_back',
    'list_chargebacks',
    'has_global_permission_for_user',
    'has_org_permission_for_user',
    'assert_global_permission',
    'assert_org_permission'
  ];
  -- SECURITY DEFINER functions clients may call. Adding to this list is a
  -- security decision: the function must check the caller itself or expose
  -- nothing sensitive.
  v_client_callable text[] := ARRAY[
    'app_player_id',
    'player_account_is_deleted',
    'can_act_for',
    'has_global_permission',
    'has_org_permission',
    'is_org_member',
    'list_my_reschedule_choices',
    'list_payout_nominations',
    'get_participant_counts',
    'oku_verified',
    'participates_in_tournament',
    'organization_bank_account_status',
    'public_player_facts',
    'public_tournament_winners',
    'registration_paused',
    'tournament_starting_list'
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
      PERFORM set_organization_bank_account(NULL, NULL, NULL, NULL, NULL, NULL);
      RAISE EXCEPTION 'P4 FAIL: % could call set_organization_bank_account', v_role;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;

    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM settle_checkout_attempt(NULL, true);
      RAISE EXCEPTION 'P4 FAIL: % could call settle_checkout_attempt', v_role;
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
      AND p.proargnames && ARRAY['p_user_id', 'p_admin_id', 'p_actor_id']::text[];
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'P6 FAIL: client-callable functions that take a user id: %. Check auth.uid() instead.', v_leaks;
  END IF;
  IF has_function_privilege('authenticated', 'has_global_permission_for_user(uuid, varchar)', 'EXECUTE')
     OR has_function_privilege('anon', 'has_org_permission_for_user(uuid, uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'P6 FAIL: a *_for_user permission variant is client-executable';
  END IF;
  RAISE NOTICE 'P6 PASS — client-callable helpers check the caller only';

  -- P7 ---------------------------------------------------------------------
  SELECT string_agg(DISTINCT p.oid::regprocedure::text, ', ')
    INTO v_leaks
    FROM pg_trigger t
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT t.tgisinternal
      AND t.tgdeferrable
      AND NOT p.prosecdef;
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'P7 FAIL: deferrable trigger functions that run as the committing role: %. Make them SECURITY DEFINER.', v_leaks;
  END IF;
  RAISE NOTICE 'P7 PASS — checks made at commit run as their owner';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
