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
