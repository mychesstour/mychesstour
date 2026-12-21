-- =============================================================================
-- users: functions (#1076)
-- canonical_email is in 041_users_table.sql, because the table's generated
-- email_canonical column needs it.
-- =============================================================================

-- Sets updated_at on every update; every table it runs on has the column.
CREATE FUNCTION update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- The day a person turns 18, as isUnderAdultAge in src. 18 years after a leap
-- year is never a leap year, so a 29 February birth has no 29 February
-- eighteenth birthday: it is 1 March. Callers compare it with current_date,
-- the server's date (UTC on Supabase), so a person counts as 18 from 00:00
-- UTC that day.
CREATE FUNCTION eighteenth_birthday(p_date_of_birth date)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN extract(month FROM p_date_of_birth) = 2 AND extract(day FROM p_date_of_birth) = 29
      THEN make_date(extract(year FROM p_date_of_birth)::integer + 18, 3, 1)
    ELSE (p_date_of_birth + interval '18 years')::date
  END;
$$;

-- Lower-cases users.email on every write, so the address is stored the way
-- mail is sent and the way signup compares it. email_canonical is generated
-- from it.
CREATE FUNCTION lower_users_email()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.email := lower(NEW.email);
  RETURN NEW;
END;
$$;

-- Whether a live account already uses the mailbox p_email reaches. The signup
-- route asks before creating the auth user, so a variant gets the usual
-- "already exists" answer instead of failing inside handle_new_user.
CREATE FUNCTION email_registered(p_email text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM users
    WHERE email_canonical = canonical_email(p_email)
      AND deleted_at IS NULL
  );
$$;

REVOKE EXECUTE ON FUNCTION email_registered(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION email_registered(text) TO service_role;
