-- =============================================================================
-- organization_staff (#1099)
-- Users who belong to an organization, with their organization role
-- (replaces organization_memberships). Exactly one owner per organization
-- with staff (trg_organization_staff_single_owner, 0106). Only
-- organization-scope roles belong here; the routes that add staff pick them.
-- =============================================================================

CREATE TABLE organization_staff (
  organization_id uuid NOT NULL,
  user_id         uuid NOT NULL,
  role_id         smallint NOT NULL,
  joined_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT organization_staff_pkey PRIMARY KEY (organization_id, user_id),
  CONSTRAINT organization_staff_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organization_staff_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT organization_staff_role_id_fkey FOREIGN KEY (role_id)
    REFERENCES roles(id) ON DELETE RESTRICT
);
