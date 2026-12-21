-- =============================================================================
-- 010 — Privilege baseline (#1072, #1073)
-- MY Chess Tour
--
-- The revised schema (docs/wiki/database-schema-revised.md) is built one table
-- at a time, one file per step: <NN><S>_<table>_<step>.sql, where NN is the
-- table's position and S the step (1 table, 2 indexes, 3 functions,
-- 4 triggers, 5 rls, 6 storage, 7 views). This file runs first.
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
