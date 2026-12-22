-- =============================================================================
-- Regression test: internal ids sized to their tables, natural keys in place
-- of unused surrogate ids, and unused indexes gone (#955).
--
-- Covers:
--   K1  ids that never leave the server are identity integers of the right
--       size, and role_id / permission_id follow roles and permissions
--   K2  tournament_schedules has no id; its primary key is the natural key
--       (prize_funder_contacts and K3, its upsert, went with platform prize
--       funding in the revised schema)
--   K4  schedule items are not audited (#1105)
--   K5  the four redundant or unused indexes are gone
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_expected text[][] := ARRAY[
    ['account_handover', 'id', 'integer'],
    ['organization_applications', 'id', 'integer'],
    ['sensitive_data_consents', 'id', 'integer'],
    ['roles', 'id', 'smallint'],
    ['permissions', 'id', 'smallint'],
    ['role_permissions', 'role_id', 'smallint'],
    ['role_permissions', 'permission_id', 'smallint'],
    ['user_global_roles', 'role_id', 'smallint'],
    ['organization_staff', 'role_id', 'smallint'],
    ['organization_invitations', 'role_id', 'smallint']
  ];
  v_i     integer;
  v_type  text;
  v_org   uuid;
  v_t     uuid;
  v_count integer;
BEGIN
  -- ===== K1 ===============================================================
  FOR v_i IN 1 .. array_length(v_expected, 1) LOOP
    SELECT data_type INTO v_type
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = v_expected[v_i][1]
       AND column_name = v_expected[v_i][2];
    IF v_type IS DISTINCT FROM v_expected[v_i][3] THEN
      RAISE EXCEPTION 'K1 FAIL: %.% is %, expected %',
        v_expected[v_i][1], v_expected[v_i][2], v_type, v_expected[v_i][3];
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name IN ('account_handover', 'organization_applications')
       AND column_name = 'id' AND is_identity <> 'YES'
  ) THEN
    RAISE EXCEPTION 'K1 FAIL: a replaced id is not an identity column';
  END IF;
  RAISE NOTICE 'K1 PASS — internal ids are sized identity integers';

  -- ===== K2 ===============================================================
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'id'
       AND table_name = 'tournament_schedules'
  ) THEN
    RAISE EXCEPTION 'K2 FAIL: tournament_schedules still has an id';
  END IF;
  SELECT pg_get_constraintdef(c.oid) INTO v_type
    FROM pg_constraint c
   WHERE c.contype = 'p' AND c.conrelid = 'tournament_schedules'::regclass;
  IF v_type IS DISTINCT FROM 'PRIMARY KEY (tournament_id, sort_order)' THEN
    RAISE EXCEPTION 'K2 FAIL: tournament_schedules has %', v_type;
  END IF;
  RAISE NOTICE 'K2 PASS — the natural key replaces the surrogate id';

  v_org := test.organization('KEYS ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline, max_participants
  ) VALUES (
    v_org, 'KEYS T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    100
  ) RETURNING id INTO v_t;

  -- ===== K4 ===============================================================
  INSERT INTO tournament_schedules (tournament_id, title, starts_at, ends_at, sort_order)
    VALUES (v_t, 'Round 1', (current_date + 30) + time '09:00', (current_date + 30) + time '12:00', 0);
  IF EXISTS (
    SELECT 1 FROM audit_logs
     WHERE table_name = 'tournament_schedules' AND record_id = v_t::text
  ) THEN
    RAISE EXCEPTION 'K4 FAIL: schedule items are audited';
  END IF;
  RAISE NOTICE 'K4 PASS — schedule items are not audited (#1105)';

  -- ===== K5 ===============================================================
  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public'
     AND indexname IN ('idx_permissions_key', 'idx_guardianships_guardian_active',
                       'idx_sensitive_data_consents_granted_by', 'idx_org_memberships_role');
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'K5 FAIL: % of the dropped indexes remain', v_count;
  END IF;
  RAISE NOTICE 'K5 PASS — the redundant and unused indexes are gone';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
