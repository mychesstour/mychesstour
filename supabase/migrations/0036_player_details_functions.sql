-- =============================================================================
-- player_details: functions (#1083)
-- =============================================================================

-- Auth signup: creates the users row, the player and its details in one
-- transaction. An account holder must be 18 or over (#710): under-18s take
-- part as a guardian's dependent. The date is compared with current_date, the
-- server's date (UTC on Supabase), as eighteenth_birthday's callers do.
-- Signup always sends a date of birth (#710), and player_details needs one.
--
-- The Terms the account holder accepted are recorded by the signup route in
-- terms_acceptances, with the version from legal.ts on the server; signup
-- metadata is never trusted for it. A dependent's handed-over account
-- (account_handover) is linked by the handover's own server path, not here.
CREATE FUNCTION handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date_of_birth date       := NULLIF(NEW.raw_user_meta_data->>'date_of_birth', '')::date;
  v_locale        app_locale := CASE
    WHEN NEW.raw_user_meta_data->>'locale' IN ('en', 'ms')
      THEN (NEW.raw_user_meta_data->>'locale')::app_locale
  END;
  v_player_id     uuid;
BEGIN
  IF v_date_of_birth IS NULL THEN
    RAISE EXCEPTION 'DATE_OF_BIRTH_REQUIRED: an account holder''s date of birth is required'
      USING ERRCODE = 'P0001';
  END IF;

  IF eighteenth_birthday(v_date_of_birth) > current_date THEN
    RAISE EXCEPTION 'UNDER_18: an account holder must be 18 or over; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.users (id, email, locale)
  VALUES (NEW.id, NEW.email, COALESCE(v_locale, 'en'));

  INSERT INTO public.players (user_id, first_name, last_name)
  VALUES (
    NEW.id,
    btrim(COALESCE(NEW.raw_user_meta_data->>'first_name', '')),
    btrim(COALESCE(NEW.raw_user_meta_data->>'last_name', ''))
  )
  RETURNING id INTO v_player_id;

  INSERT INTO public.player_details (player_id, date_of_birth)
  VALUES (v_player_id, v_date_of_birth);

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION handle_new_user() FROM PUBLIC, anon, authenticated;

-- self_managed_minor (#711): true when the player has an account of their own
-- and their date of birth makes them under 18 today (eighteenth_birthday
-- against current_date, the server's UTC date), so someone born on
-- 29 February is 18 on 1 March, matching isUnderAdultAge in
-- src/lib/auth/adult-age.ts. Dependents (no account) are exempt: a guardian
-- registers them.
--
-- Signup refuses under-18s (#710), PATCH /api/v1/profile won't save an
-- under-18 date of birth on a player with an account, and checkout refuses an
-- under-18 participant with an account of their own. This is the database
-- backstop, for a date of birth written some other way: support or a script.
CREATE FUNCTION self_managed_minor(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM players p
    JOIN player_details d ON d.player_id = p.id
    WHERE p.id = p_player_id
      AND p.user_id IS NOT NULL
      AND eighteenth_birthday(d.date_of_birth) > current_date
  );
$$;

REVOKE EXECUTE ON FUNCTION self_managed_minor(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION self_managed_minor(uuid) TO service_role;

-- Constraint trigger trg_players_has_details: every player has a
-- player_details row. Deferred to commit, because the players row is written
-- first and its details in the same transaction.
CREATE FUNCTION check_player_has_details()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM players WHERE id = NEW.id)
     AND NOT EXISTS (SELECT 1 FROM player_details WHERE player_id = NEW.id) THEN
    RAISE EXCEPTION 'PLAYER_DETAILS_MISSING: player % has no player_details row', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_player_has_details() FROM PUBLIC, anon, authenticated;

-- player_details.contact_email is a notification address for a dependent with
-- no login (#712), never a sign-in identity: it is set only while the player
-- has no account (players.user_id IS NULL). A rule across two tables, so a
-- trigger, not a CHECK.
CREATE FUNCTION guard_player_details_contact_email()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.contact_email IS NOT NULL
     AND EXISTS (SELECT 1 FROM players WHERE id = NEW.player_id AND user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'CONTACT_EMAIL_DEPENDENT_ONLY: only a dependent with no account has a contact email'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_player_details_contact_email() FROM PUBLIC, anon, authenticated;
