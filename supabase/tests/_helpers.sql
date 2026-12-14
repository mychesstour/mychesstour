-- Fixtures shared by the SQL suites. run.sh loads this file before the suites;
-- it isn't a suite itself (the leading underscore keeps it out of the list).
--
-- Everything lives in the `test` schema, which is dropped and recreated on
-- every load, so nothing here is part of the application schema and the
-- function-privilege checks on `public` never see it.

DROP SCHEMA IF EXISTS test CASCADE;
CREATE SCHEMA test;
-- Suites call these after SET ROLE authenticated too. They are SECURITY
-- DEFINER so a fixture lookup doesn't depend on the role's RLS.
GRANT USAGE ON SCHEMA test TO PUBLIC;

-- An account, created the way signup creates one: an auth.users row, whose
-- trigger (handle_new_user) writes the users row (id = the auth id) and the
-- account holder's own player_profiles row. Returns the account's id.
-- p_id picks the auth id; the player row always gets its own random id, so a
-- suite can't pass a user id where a player id belongs and still pass.
CREATE FUNCTION test.account(
  p_email      text,
  p_first_name text DEFAULT 'Test',
  p_last_name  text DEFAULT 'User',
  p_id         uuid DEFAULT gen_random_uuid(),
  p_dob        date DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (
    p_id,
    p_email,
    jsonb_strip_nulls(jsonb_build_object(
      'first_name', p_first_name,
      'last_name', p_last_name,
      'date_of_birth', p_dob
    ))
  );
  RETURN p_id;
END;
$$;

-- The player row of an account.
CREATE FUNCTION test.player_of(p_user_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM player_profiles WHERE user_id = p_user_id;
$$;

-- A player id from either a player id or an account id: fixtures that build
-- a participant from an account pass it through here.
CREATE FUNCTION test.pid(p_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT id FROM player_profiles WHERE id = p_id),
    (SELECT id FROM player_profiles WHERE user_id = p_id)
  );
$$;

-- A player with no account (a dependent), with no guardianship yet. Returns
-- the player id.
CREATE FUNCTION test.dependent(
  p_first_name text DEFAULT 'Test',
  p_last_name  text DEFAULT 'Dependent',
  p_dob        date DEFAULT NULL
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO player_profiles (first_name, last_name, date_of_birth)
  VALUES (p_first_name, p_last_name, p_dob)
  RETURNING id;
$$;

-- A platform admin: an account holding the platform_admin role, which grants
-- platform.manage. The admin functions check the actor they are given (#1002).
CREATE FUNCTION test.admin(
  p_email text DEFAULT 'admin+' || gen_random_uuid() || '@test.local'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := test.account(p_email, 'Platform', 'Admin');
BEGIN
  PERFORM test.grant(v_id, 'platform_admin');
  RETURN v_id;
END;
$$;

-- Gives an account a role: a global one (platform_admin) when p_org_id is
-- NULL, otherwise that role in the organization (owner, admin, member).
CREATE FUNCTION test.grant(p_user_id uuid, p_role text, p_org_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_org_id IS NULL THEN
    INSERT INTO user_global_roles (user_id, role_id)
    SELECT p_user_id, id FROM roles WHERE name = p_role AND scope = 'global'
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO organization_memberships (organization_id, user_id, role_id)
    SELECT p_org_id, p_user_id, id FROM roles WHERE name = p_role AND scope = 'organization'
    ON CONFLICT (organization_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'test.grant: no % role %', CASE WHEN p_org_id IS NULL THEN 'global' ELSE 'organization' END, p_role;
  END IF;
END;
$$;
