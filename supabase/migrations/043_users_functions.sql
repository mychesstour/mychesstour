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

-- Whether an account, live or deactivated, already uses the mailbox p_email
-- reaches. The signup route asks before creating the auth user, so a variant
-- gets the usual "already exists" answer instead of failing inside
-- handle_new_user. A deactivated account counts: its owner signs in to bring
-- it back rather than signing up again.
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
  );
$$;

REVOKE EXECUTE ON FUNCTION email_registered(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION email_registered(text) TO service_role;

-- Cancels a pending account deletion when its owner signs in (#1051).
-- Deleting an account sets deleted_at, and the purge (#1050) deletes the auth
-- user 30 days later. A sign-in before then moves auth.users.last_sign_in_at,
-- and this clears deleted_at: the account is live again and the purge passes
-- it by. It runs in the database, so every sign-in method (password, OAuth,
-- magic link) is covered. What deletion ended stays ended: the guardianships
-- over the user's own player that end_guardianships_on_account_deletion
-- revoked (153) are not restored. #1051 still has to confirm that a token
-- refresh leaves last_sign_in_at alone, and to sign the user out everywhere
-- when deletion starts.
CREATE FUNCTION reactivate_account_on_sign_in()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.last_sign_in_at IS NOT NULL
     AND NEW.last_sign_in_at IS DISTINCT FROM OLD.last_sign_in_at THEN
    UPDATE users
       SET deleted_at = NULL
     WHERE id = NEW.id
       AND deleted_at IS NOT NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION reactivate_account_on_sign_in() FROM PUBLIC, anon, authenticated;
