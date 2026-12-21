-- =============================================================================
-- user_global_roles (#1077)
-- Platform-wide roles held by a user (platform_admin). Granted and revoked by
-- hand in SQL for now (platform.role.grant / platform.role.revoke aren't built).
-- =============================================================================

CREATE TABLE user_global_roles (
  user_id uuid NOT NULL,
  role_id smallint NOT NULL,

  CONSTRAINT user_global_roles_pkey PRIMARY KEY (user_id, role_id),
  CONSTRAINT user_global_roles_role_id_fkey FOREIGN KEY (role_id)
    REFERENCES roles(id) ON DELETE RESTRICT,
  CONSTRAINT user_global_roles_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE
);
