-- =============================================================================
-- roles (#1073)
-- Data-driven roles. A global role applies platform-wide (user_global_roles);
-- an organization role applies within one organization (organization_staff).
-- The rows are reference data from the permission matrices in
-- docs/wiki/database-schema-revised.md#accounts-and-roles: every environment
-- needs them, production included, so they are a migration, not seed data.
-- =============================================================================

CREATE TYPE role_scope AS ENUM ('global', 'organization');

CREATE TABLE roles (
  id    smallint GENERATED ALWAYS AS IDENTITY,
  name  varchar(50) NOT NULL,
  scope role_scope NOT NULL,

  CONSTRAINT roles_pkey PRIMARY KEY (id),
  CONSTRAINT uq_roles_name UNIQUE (name)
);

INSERT INTO roles (name, scope) VALUES
  ('platform_admin', 'global'),
  ('owner', 'organization'),
  ('admin', 'organization');
