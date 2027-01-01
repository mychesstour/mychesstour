-- =============================================================================
-- users: functions (#1076)
-- canonical_email is in 0008_users_table.sql, because the table's generated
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
-- magic link) is covered. Refreshing a session doesn't cancel anything:
-- Supabase Auth writes last_sign_in_at only when it creates a session, not
-- when it refreshes one.
--
-- What deletion ended stays ended: the guardianships over the user's own
-- player that end_guardianships_on_account_deletion revoked (0058) are not
-- restored. A closed account (users.closed_at) never comes back. The email
-- that says so is queued in account_deletion_emails (#1052).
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
       AND deleted_at IS NOT NULL
       AND closed_at IS NULL;

    IF FOUND THEN
      INSERT INTO account_deletion_emails (user_id, step)
      VALUES (NEW.id, 'cancelled')
      ON CONFLICT (user_id) DO UPDATE
        SET step = EXCLUDED.step,
            helper_access_ended = EXCLUDED.helper_access_ended,
            created_at = EXCLUDED.created_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION reactivate_account_on_sign_in() FROM PUBLIC, anon, authenticated;

-- When users.deleted_at is first set: refused while something is unsettled,
-- and an application for an organization that was never approved is withdrawn.
-- Its documents then go 30 days later with the document purge, before the
-- account does. Signing in again doesn't bring the application back.
--
-- It ends the user's sessions, and their refresh tokens go by cascade, so the
-- only way back is a new sign-in (#1051). An access token already handed out
-- still works until it runs out, an hour at most. It also queues the email
-- (#1052). end_guardianships_on_deletion runs before this trigger (they fire in
-- name order) and stamps the access it ends with this transaction's now().
-- SECURITY DEFINER because only postgres may write to auth.sessions.
CREATE FUNCTION start_account_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_blocker text := account_deletion_blocker(NEW.id);
BEGIN
  IF v_blocker IS NOT NULL THEN
    RAISE EXCEPTION '%: settle this before the account is deleted', v_blocker
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE organizations
     SET deleted_at = now()
   WHERE created_by = NEW.id
     AND approved_at IS NULL
     AND deleted_at IS NULL;

  DELETE FROM auth.sessions WHERE user_id = NEW.id;

  INSERT INTO account_deletion_emails (user_id, step, helper_access_ended)
  VALUES (NEW.id, 'requested', EXISTS (
    SELECT 1
    FROM guardianships g
    JOIN players p ON p.id = g.dependent_player_id
    WHERE p.user_id = NEW.id AND g.status = 'revoked' AND g.revoked_at = now()))
  ON CONFLICT (user_id) DO UPDATE
    SET step = EXCLUDED.step,
        helper_access_ended = EXCLUDED.helper_access_ended,
        created_at = EXCLUDED.created_at;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION start_account_deletion() FROM PUBLIC, anon, authenticated;
