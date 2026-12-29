-- =============================================================================
-- Regression test: organization_pricing_plans (#1096).
--
-- Covers:
--   P1  set_organization_pricing_plan needs platform.org_pricing_plan.update,
--       a plan, a reason that isn't blank, and an approved, live organization
--   P2  a change appends a row and reports the previous plan; setting the
--       plan an organization is already on writes nothing (changed: false)
--   P3  the rows are append-only (55000 APPEND_ONLY), but the organization's
--       hard delete still takes them with it
--   P4  every new row is audited
--   P5  reads: admins holding platform.org_pricing_plan.read only; clients
--       write nothing, can't call set_organization_pricing_plan and can't
--       read a change's reason
--   P6  a tournament published before a change keeps its commission, and one
--       published after it gets the new plan's (#1063)
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs, so it builds throwaway
-- fixtures and persists NOTHING. A failing assertion RAISEs; on success it
-- prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.published(p_org uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants
  ) VALUES (
    p_org, 'Plan ' || gen_random_uuid(), 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100
  ) RETURNING id INTO v_id;
  UPDATE tournaments
  SET status = 'published', slug = 't-' || gen_random_uuid(), published_at = now(),
      registration_closed_at = registration_deadline
  WHERE id = v_id;
  RETURN v_id;
END $$;

DO $$
DECLARE
  v_owner_auth uuid := gen_random_uuid();
  v_owner      uuid;
  v_admin      uuid;
  v_org        uuid;
  v_pending    uuid;
  v_deleted    uuid;
  v_other      uuid;
  v_result     jsonb;
  v_count      integer;
  v_reason     text;
  v_before     uuid;
  v_after      uuid;
BEGIN
  -- ---- fixtures ------------------------------------------------------------
  v_owner := test.account('plan.owner@gmail.com', 'Pat', 'Owner', v_owner_auth);
  v_admin := test.admin();
  v_org := test.organization('PLAN ORG', true, v_owner);
  v_pending := test.organization('PLAN PENDING ORG', false, v_owner);
  v_deleted := test.organization('PLAN DELETED ORG', true, v_owner);
  v_other := test.organization('PLAN OTHER ORG', true, v_owner);
  UPDATE organizations SET deleted_at = now() WHERE id = v_deleted;

  -- ---- P1: who, what and which organization --------------------------------
  BEGIN
    PERFORM set_organization_pricing_plan(v_owner, v_org, 'sports_body', 'Certificate 12/2026');
    RAISE EXCEPTION 'P1 FAIL: an organizer changed their own plan';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM set_organization_pricing_plan(v_admin, v_org, NULL, 'Certificate 12/2026');
    RAISE EXCEPTION 'P1 FAIL: a NULL plan was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE 'INVALID_PRICING_PLAN:%' THEN RAISE; END IF;
  END;
  FOREACH v_reason IN ARRAY ARRAY[NULL, '', '   '] LOOP
    BEGIN
      PERFORM set_organization_pricing_plan(v_admin, v_org, 'sports_body', v_reason);
      RAISE EXCEPTION 'P1 FAIL: a blank reason was accepted';
    EXCEPTION WHEN SQLSTATE '22023' THEN
      IF SQLERRM NOT LIKE 'INVALID_PRICING_PLAN: a reason%' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    PERFORM set_organization_pricing_plan(v_admin, v_pending, 'sports_body', 'Certificate 12/2026');
    RAISE EXCEPTION 'P1 FAIL: a plan set on an organization under review';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    IF SQLERRM NOT LIKE 'ORGANIZATION_NOT_FOUND:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM set_organization_pricing_plan(v_admin, v_deleted, 'sports_body', 'Certificate 12/2026');
    RAISE EXCEPTION 'P1 FAIL: a plan set on a deleted organization';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  RAISE NOTICE 'P1 PASS — an admin sets a plan on an approved, live organization';

  -- ---- P2: changes append; a repeat writes nothing ---------------------------
  v_result := set_organization_pricing_plan(v_admin, v_org, 'standard', 'Certificate 12/2026');
  IF NOT (v_result->>'changed')::boolean OR v_result->>'previous_plan' IS NOT NULL THEN
    RAISE EXCEPTION 'P2 FAIL: first plan = %', v_result;
  END IF;
  v_result := set_organization_pricing_plan(v_admin, v_org, 'sports_body', 'Certificate 12/2026');
  IF NOT (v_result->>'changed')::boolean OR v_result->>'previous_plan' <> 'standard' THEN
    RAISE EXCEPTION 'P2 FAIL: a change = %', v_result;
  END IF;
  v_result := set_organization_pricing_plan(v_admin, v_org, 'sports_body', 'Certificate 12/2026');
  IF (v_result->>'changed')::boolean THEN
    RAISE EXCEPTION 'P2 FAIL: a repeat reported a change: %', v_result;
  END IF;
  SELECT count(*) INTO v_count FROM organization_pricing_plans WHERE organization_id = v_org;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'P2 FAIL: % rows after two changes and a repeat', v_count;
  END IF;
  IF EXISTS (
    SELECT 1 FROM organization_pricing_plans
    WHERE organization_id = v_org AND reason IS DISTINCT FROM 'Certificate 12/2026'
  ) THEN
    RAISE EXCEPTION 'P2 FAIL: the reason was not stored with the change';
  END IF;
  RAISE NOTICE 'P2 PASS — a change appends, a repeat is a no-op';

  -- ---- P3: append-only, but cascades ------------------------------------------
  BEGIN
    UPDATE organization_pricing_plans SET plan = 'standard' WHERE organization_id = v_org;
    RAISE EXCEPTION 'P3 FAIL: a plan row was changed';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM NOT LIKE 'APPEND_ONLY: organization_pricing_plans%' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM organization_pricing_plans WHERE organization_id = v_org;
    RAISE EXCEPTION 'P3 FAIL: a plan row was deleted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;

  -- ---- P4: audited ---------------------------------------------------------------
  SELECT count(*) INTO v_count FROM audit_logs
   WHERE table_name = 'organization_pricing_plans' AND organization_id = v_org AND action = 'INSERT';
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'P4 FAIL: % audited inserts for 2 plan rows', v_count;
  END IF;
  RAISE NOTICE 'P4 PASS — plan changes audited against the organization';

  -- ---- P5: reads -------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner_auth, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_pricing_plans WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'P5 FAIL: the organizer reads % plan rows (staff policy arrives with #1099)', v_count;
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_organization_pricing_plan(v_owner, v_org, 'standard', 'Certificate 12/2026');
    RAISE EXCEPTION 'P5 FAIL: a client called set_organization_pricing_plan';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
    RAISE EXCEPTION 'P5 FAIL: a client inserted a plan';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM organization_pricing_plans WHERE organization_id = v_org;
  RESET ROLE;
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'P5 FAIL: the admin reads % of 2 plan rows', v_count;
  END IF;
  IF has_column_privilege('authenticated', 'organization_pricing_plans', 'reason', 'SELECT')
     OR has_column_privilege('anon', 'organization_pricing_plans', 'reason', 'SELECT') THEN
    RAISE EXCEPTION 'P5 FAIL: a client can read why a plan was changed';
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'P5 PASS — admins read plans; clients write none';

  -- ---- P6: only later tournaments ----------------------------------------------
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_other, 'standard');
  v_before := pg_temp.published(v_other);
  PERFORM set_organization_pricing_plan(v_admin, v_other, 'sports_body', 'Certificate 12/2026');
  v_after := pg_temp.published(v_other);
  IF (SELECT commission_rate FROM tournament_details WHERE tournament_id = v_before) <> 7
     OR (SELECT commission_rate FROM tournament_details WHERE tournament_id = v_after) <> 5 THEN
    RAISE EXCEPTION 'P6 FAIL: the rates should be 7 before the change and 5 after it';
  END IF;
  RAISE NOTICE 'P6 PASS — a change applies only to tournaments published after it';

  DELETE FROM organizations WHERE id = v_org;
  IF EXISTS (SELECT 1 FROM organization_pricing_plans WHERE organization_id = v_org) THEN
    RAISE EXCEPTION 'P3 FAIL: plan rows outlived their organization';
  END IF;
  RAISE NOTICE 'P3 PASS — append-only rows, gone with their organization';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
