-- =============================================================================
-- role_permissions (#1075)
-- Which permissions each role grants, from the permission matrices in
-- docs/wiki/database-schema-revised.md#accounts-and-roles:
--   - platform_admin: every platform key
--   - owner: every organization key
--   - admin: the organization keys the matrix ticks for admin
-- =============================================================================

CREATE TABLE role_permissions (
  role_id       smallint NOT NULL,
  permission_id smallint NOT NULL,

  CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_id),
  CONSTRAINT role_permissions_permission_id_fkey FOREIGN KEY (permission_id)
    REFERENCES permissions(id) ON DELETE CASCADE,
  CONSTRAINT role_permissions_role_id_fkey FOREIGN KEY (role_id)
    REFERENCES roles(id) ON DELETE CASCADE
);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.name = 'platform_admin'
  AND p.key LIKE 'platform.%';

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE r.name = 'owner'
  AND p.key NOT LIKE 'platform.%';

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.key IN (
  'pricing_plan.read',
  'staff.invite',
  'tournament.read',
  'tournament.create',
  'tournament.delete',
  'tournament.update',
  'tournament.publish',
  'tournament.registration.close',
  'tournament.reschedule',
  'registration.read',
  'registration.export',
  'payment.read',
  'chargeback.read',
  'refund.read',
  'payout.read',
  'winner.update'
)
WHERE r.name = 'admin';
