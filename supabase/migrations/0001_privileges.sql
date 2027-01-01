-- =============================================================================
-- Privilege baseline (#1072, #1073)
-- MY Chess Tour
--
-- The schema (docs/wiki/database-schema-revised.md) is built one table at a
-- time in dependency order, one file per step: <NNNN>_<table>_<step>.sql, the
-- steps being table, functions, triggers, rls, storage and views. NNNN is only
-- the order the files run in. This one runs first.
--
-- Clients never write to a public table (#951). Every write goes through the
-- service-role client (API routes) or a SECURITY DEFINER function, and browser
-- code only touches Storage. The client roles keep SELECT, and RLS decides
-- which rows they read. Revoking the default privileges here means every table
-- created by a later file starts without client writes.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- No GraphQL (#952): the app uses PostgREST only, and Supabase installs
-- pg_graphql by default.
DROP EXTENSION IF EXISTS pg_graphql;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLES FROM anon, authenticated;
