-- =============================================================================
-- Regression test: clients can't write to any public table (#951).
--
-- Every write goes through the service-role client (API routes and SECURITY
-- DEFINER functions). Supabase grants anon and authenticated every privilege
-- on a new table by default, so a table created without a REVOKE would let any
-- signed-in user write to it straight through PostgREST wherever a policy
-- allows it. This is the guard for FUTURE tables, alongside
-- function_privileges.sql for functions.
--
-- Covers:
--   T1  no table or view in public grants INSERT, UPDATE, DELETE, TRUNCATE,
--       REFERENCES or TRIGGER to anon or authenticated, at table or column
--       level
--   T2  no RLS policy in public allows a client write: every policy is FOR
--       SELECT
--   T3  a new table starts without client write grants (default privileges)
--   T4  writing to a table as authenticated is refused with
--       insufficient_privilege (42501)
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs and keeps nothing. A
-- failing assertion RAISEs; on success it prints "ALL SCENARIOS PASSED" via
-- NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_leaks text;
BEGIN
  -- T1 ---------------------------------------------------------------------
  SELECT string_agg(DISTINCT format('%s %s to %s', c.relname, p.privilege, r.rolname), ', ')
    INTO v_leaks
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                       ('REFERENCES'), ('TRIGGER')) AS p(privilege)
    CROSS JOIN pg_roles r
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND r.rolname IN ('anon', 'authenticated')
     AND has_table_privilege(r.oid, c.oid, p.privilege);
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'T1 FAIL: client roles can write to: %. REVOKE the privilege in the migration that created the table.', v_leaks;
  END IF;

  SELECT string_agg(DISTINCT format('%s.%s %s to %s', c.relname, a.attname, p.privilege, r.rolname), ', ')
    INTO v_leaks
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p(privilege)
    CROSS JOIN pg_roles r
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND r.rolname IN ('anon', 'authenticated')
     AND has_column_privilege(r.oid, c.oid, a.attnum, p.privilege);
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'T1 FAIL: client roles can write to columns: %', v_leaks;
  END IF;
  RAISE NOTICE 'T1 PASS — no client write privilege on any public table or view';

  -- T2 ---------------------------------------------------------------------
  SELECT string_agg(format('%s "%s" (%s)', tablename, policyname, cmd), ', ' ORDER BY tablename, policyname)
    INTO v_leaks
    FROM pg_policies
   WHERE schemaname = 'public'
     AND cmd <> 'SELECT';
  IF v_leaks IS NOT NULL THEN
    RAISE EXCEPTION 'T2 FAIL: write policies in public: %. Writes go through the API; make the policy FOR SELECT.', v_leaks;
  END IF;
  RAISE NOTICE 'T2 PASS — every public RLS policy is FOR SELECT';

  -- T3 ---------------------------------------------------------------------
  CREATE TABLE public.table_privileges_probe (id integer);
  IF has_table_privilege('authenticated', 'public.table_privileges_probe', 'INSERT')
     OR has_table_privilege('anon', 'public.table_privileges_probe', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.table_privileges_probe', 'DELETE')
     OR has_table_privilege('anon', 'public.table_privileges_probe', 'TRUNCATE') THEN
    RAISE EXCEPTION 'T3 FAIL: a new table starts with client write grants; fix the default privileges';
  END IF;
  DROP TABLE public.table_privileges_probe;
  RAISE NOTICE 'T3 PASS — a new table starts without client write grants';

  -- T4 ---------------------------------------------------------------------
  BEGIN
    SET LOCAL ROLE authenticated;
    UPDATE organizations SET approval_status = 'approved' WHERE false;
    RESET ROLE;
    RAISE EXCEPTION 'T4 FAIL: authenticated could UPDATE organizations';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE authenticated;
    INSERT INTO organization_memberships (organization_id, user_id, role_id)
      SELECT NULL, NULL, NULL WHERE false;
    RESET ROLE;
    RAISE EXCEPTION 'T4 FAIL: authenticated could INSERT into organization_memberships';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  BEGIN
    SET LOCAL ROLE anon;
    DELETE FROM payments WHERE false;
    RESET ROLE;
    RAISE EXCEPTION 'T4 FAIL: anon could DELETE from payments';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  RAISE NOTICE 'T4 PASS — client writes are refused with 42501';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
