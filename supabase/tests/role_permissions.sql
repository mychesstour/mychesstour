-- =============================================================================
-- Regression test: each role grants the keys its permission matrix ticks
-- (#1075).
--
-- Covers:
--   R1  platform_admin holds every platform.* key and nothing else
--   R2  owner holds every organization key and no platform.* key
--   R3  admin holds exactly the organization keys ticked for admin: it may
--       delete tournaments but not cancel them, and holds none of the
--       owner-only keys (org.*, staff.role.update, staff.remove,
--       bank_account.*, payout.request, payout.beneficiary.*)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_keys text[] := ARRAY[
    'chargeback.read',
    'payment.read',
    'payout.read',
    'pricing_plan.read',
    'refund.read',
    'registration.export',
    'registration.read',
    'staff.invite',
    'tournament.create',
    'tournament.delete',
    'tournament.publish',
    'tournament.read',
    'tournament.registration.close',
    'tournament.reschedule',
    'tournament.update',
    'winner.update'
  ];
  v_held     text[];
  v_expected text[];
BEGIN
  -- ---- R1: platform_admin ---------------------------------------------------
  SELECT array_agg(p.key ORDER BY p.key) INTO v_held
  FROM role_permissions rp
  JOIN roles r ON r.id = rp.role_id
  JOIN permissions p ON p.id = rp.permission_id
  WHERE r.name = 'platform_admin';
  SELECT array_agg(key ORDER BY key) INTO v_expected
  FROM permissions WHERE key LIKE 'platform.%';
  IF v_held IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'R1 FAIL: platform_admin holds %, expected %', v_held, v_expected;
  END IF;
  RAISE NOTICE 'R1 PASS — platform_admin holds the % platform keys', cardinality(v_held);

  -- ---- R2: owner ------------------------------------------------------------
  SELECT array_agg(p.key ORDER BY p.key) INTO v_held
  FROM role_permissions rp
  JOIN roles r ON r.id = rp.role_id
  JOIN permissions p ON p.id = rp.permission_id
  WHERE r.name = 'owner';
  SELECT array_agg(key ORDER BY key) INTO v_expected
  FROM permissions WHERE key NOT LIKE 'platform.%';
  IF v_held IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'R2 FAIL: owner holds %, expected %', v_held, v_expected;
  END IF;
  RAISE NOTICE 'R2 PASS — owner holds the % organization keys', cardinality(v_held);

  -- ---- R3: admin ------------------------------------------------------------
  SELECT array_agg(p.key ORDER BY p.key) INTO v_held
  FROM role_permissions rp
  JOIN roles r ON r.id = rp.role_id
  JOIN permissions p ON p.id = rp.permission_id
  WHERE r.name = 'admin';
  IF v_held IS DISTINCT FROM v_admin_keys THEN
    RAISE EXCEPTION 'R3 FAIL: admin holds %, expected %', v_held, v_admin_keys;
  END IF;
  RAISE NOTICE 'R3 PASS — admin holds the % keys ticked for it', cardinality(v_held);

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
