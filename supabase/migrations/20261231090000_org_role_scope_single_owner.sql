-- =============================================================================
-- Enforce organization role scope and a single owner in the database (#960,
-- from the #861 review). Both rules lived only in function code.
--
-- Role scope: a membership or invitation must carry an organization-scope
-- role; role_id could point at platform_admin. roles gets UNIQUE (id, scope),
-- organization_memberships and organization_invitations get a role_scope
-- column fixed to 'organization', and their FK becomes (role_id, role_scope)
-- -> roles (id, scope).
--
-- One owner: an organization with members has exactly one owner. A deferred
-- constraint trigger on organization_memberships checks each organization a
-- statement touched, at commit, so a transfer can swap two roles inside one
-- transaction. It refuses (P0001):
--   ORG_OWNER_REQUIRED  the last owner is removed or demoted while members
--                       remain
--   ORG_SINGLE_OWNER    a second owner is added
-- An organization with no members (an application not yet approved, or one
-- whose memberships were all removed) has no owner to check. Neither has an
-- organization row that is gone.
--
-- Deleting an owner's account cascades to their membership, so it is refused
-- while other members remain, until ownership has moved (#959).
-- =============================================================================

-- ---- role scope -------------------------------------------------------------

ALTER TABLE roles ADD CONSTRAINT uq_roles_id_scope UNIQUE (id, scope);

ALTER TABLE organization_memberships
  ADD COLUMN role_scope role_scope NOT NULL DEFAULT 'organization',
  ADD CONSTRAINT chk_organization_memberships_role_scope
    CHECK (role_scope = 'organization'),
  DROP CONSTRAINT organization_memberships_role_id_fkey,
  ADD CONSTRAINT organization_memberships_role_fkey
    FOREIGN KEY (role_id, role_scope) REFERENCES roles (id, scope)
    ON DELETE RESTRICT;

ALTER TABLE organization_invitations
  ADD COLUMN role_scope role_scope NOT NULL DEFAULT 'organization',
  ADD CONSTRAINT chk_organization_invitations_role_scope
    CHECK (role_scope = 'organization'),
  DROP CONSTRAINT organization_invitations_role_id_fkey,
  ADD CONSTRAINT organization_invitations_role_fkey
    FOREIGN KEY (role_id, role_scope) REFERENCES roles (id, scope)
    ON DELETE RESTRICT;

-- ---- one owner --------------------------------------------------------------

CREATE OR REPLACE FUNCTION assert_organization_single_owner(p_org_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_members integer;
  v_owners  integer;
BEGIN
  PERFORM 1 FROM organizations WHERE id = p_org_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT count(*), count(*) FILTER (WHERE r.name = 'owner')
    INTO v_members, v_owners
    FROM organization_memberships m
    JOIN roles r ON r.id = m.role_id
   WHERE m.organization_id = p_org_id;

  IF v_members > 0 AND v_owners = 0 THEN
    RAISE EXCEPTION 'ORG_OWNER_REQUIRED: organization % would be left without an owner', p_org_id
      USING ERRCODE = 'P0001';
  END IF;
  IF v_owners > 1 THEN
    RAISE EXCEPTION 'ORG_SINGLE_OWNER: organization % would have % owners', p_org_id, v_owners
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION check_organization_single_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM assert_organization_single_owner(OLD.organization_id);
  END IF;
  IF TG_OP = 'INSERT'
     OR (TG_OP = 'UPDATE' AND NEW.organization_id IS DISTINCT FROM OLD.organization_id) THEN
    PERFORM assert_organization_single_owner(NEW.organization_id);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION assert_organization_single_owner(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION check_organization_single_owner() FROM PUBLIC, anon, authenticated;

CREATE CONSTRAINT TRIGGER enforce_single_owner
  AFTER INSERT OR UPDATE OF role_id, organization_id OR DELETE ON organization_memberships
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_organization_single_owner();
