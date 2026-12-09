-- =============================================================================
-- Each user's language (#899, part of #452).
--
-- Emails were always English. users.locale records the language a person
-- reads the site in, so emails can be sent in it.
--
--   app_locale    the site's languages: en, ms.
--   users.locale  defaults to en. Set from the page locale at sign-up, and
--                 whenever a signed-in user switches language (the API writes
--                 it with the service role; clients still can't update users).
--                 Logging in sets the NEXT_LOCALE cookie from it.
--
--   handle_new_user  copies raw_user_meta_data->>'locale' onto the new row.
--                 A missing or unknown value leaves the default (en), so a bad
--                 value can never fail a sign-up. An account claim keeps the
--                 dependent's existing row: it takes the claimant's locale
--                 only when one was sent.
--
-- Existing users get en, the only language emails were sent in before.
-- =============================================================================

CREATE TYPE app_locale AS ENUM ('en', 'ms');

ALTER TABLE users ADD COLUMN locale app_locale NOT NULL DEFAULT 'en';

CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  v_terms_version varchar(20) := NULLIF(NEW.raw_user_meta_data->>'terms_version', '');
  v_date_of_birth date        := NULLIF(NEW.raw_user_meta_data->>'date_of_birth', '')::date;
  v_claim_hash    text        := NULLIF(NEW.raw_user_meta_data->>'claim_token_hash', '');
  v_locale        app_locale  := CASE
    WHEN NEW.raw_user_meta_data->>'locale' IN ('en', 'ms')
      THEN (NEW.raw_user_meta_data->>'locale')::app_locale
  END;
  v_claim_email   text;
BEGIN
  IF v_claim_hash IS NOT NULL THEN
    SELECT email INTO v_claim_email
      FROM account_claims
      WHERE token_hash = v_claim_hash
        AND status = 'pending'
        AND expires_at > now();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CLAIM_INVALID: this handover link is no longer valid'
        USING ERRCODE = 'P0001';
    END IF;
    IF canonical_email(NEW.email) IS DISTINCT FROM canonical_email(v_claim_email) THEN
      RAISE EXCEPTION 'CLAIM_EMAIL_MISMATCH: the account must use the address the link was sent to'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.email_confirmed_at IS NOT NULL THEN
      PERFORM link_claimed_account(NEW.id, NEW.email, NEW.email_confirmed_at,
                                   v_claim_hash, v_terms_version);
      IF v_locale IS NOT NULL THEN
        UPDATE public.users SET locale = v_locale WHERE auth_user_id = NEW.id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF v_date_of_birth >
     ((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - interval '18 years')::date THEN
    RAISE EXCEPTION 'UNDER_18: an account holder must be 18 or over; under-18s take part through a parent or guardian''s account'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.users (
    id, auth_user_id, email, first_name, last_name,
    terms_version, terms_accepted_at, locale
  )
  VALUES (
    NEW.id,
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'first_name', ''),
    COALESCE(NEW.raw_user_meta_data->>'last_name', ''),
    v_terms_version,
    CASE WHEN v_terms_version IS NULL THEN NULL ELSE now() END,
    COALESCE(v_locale, 'en')
  );

  INSERT INTO public.player_profiles (user_id, date_of_birth)
  VALUES (NEW.id, v_date_of_birth);

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'handle_new_user failed: % (SQLSTATE: %)', SQLERRM, SQLSTATE
      USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;
