-- =============================================================================
-- Regression test: the emails about an account deletion (#1052):
-- account_deletion_emails and claim_account_deletion_emails.
--
-- Covers:
--   E1  starting a deletion queues 'requested', in the user's locale, with the
--       day the 30 days end; taking it a second time returns nothing. The
--       helper line is only set when this deletion ended someone's access
--   E2  a refresh queues nothing; signing in queues 'cancelled'; signing in to
--       a live account queues nothing
--   E3  a sign-in before the first email leaves one email: 'cancelled'
--   E4  a deletion undone by hand sends nothing, and leaves no row
--   E5  the limit holds, oldest first, and p_user_id takes only that user's
--   E6  a closed account isn't emailed, and a deleted one takes its row along
--   E7  clients can't read the table or call the function
--
-- Runs inside a transaction that ROLLBACKs. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.take(p_user uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(concat_ws(' ', email, name, locale, step,
                              (kept_until AT TIME ZONE 'Asia/Kuala_Lumpur')::date - (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date,
                              helper_access_ended), ';')
  FROM claim_account_deletion_emails(10, p_user);
$$;

CREATE FUNCTION pg_temp.start(p_user uuid) RETURNS void
LANGUAGE sql AS $$ UPDATE users SET deleted_at = now() WHERE id = p_user; $$;

CREATE FUNCTION pg_temp.sign_in(p_user uuid) RETURNS void
LANGUAGE sql AS $$
  UPDATE auth.users SET last_sign_in_at = COALESCE(last_sign_in_at, now()) + interval '1 minute' WHERE id = p_user;
$$;

DO $$
DECLARE
  v_ana    uuid := test.account('del.ana@test.local', 'Ana', 'Away');
  v_ben    uuid := test.account('del.ben@test.local', 'Ben', 'Back');
  v_helper uuid := test.account('del.helper@test.local', 'Hal', 'Helper');
  v_got    text;
BEGIN
  UPDATE users SET locale = 'ms' WHERE id = v_ana;
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method, created_at)
    VALUES (v_helper, test.pid(v_ana), 'carer', 'authorised', 'guardian_attestation', now() - interval '2 days'),
           (v_helper, test.pid(v_ben), 'carer', 'authorised', 'guardian_attestation', now() - interval '2 days');
  UPDATE guardianships SET status = 'revoked', revoked_at = now() - interval '1 day'
   WHERE dependent_player_id = test.pid(v_ben);

  -- ===== E1 ===============================================================
  PERFORM pg_temp.start(v_ana);
  PERFORM pg_temp.start(v_ben);
  v_got := pg_temp.take(v_ana);
  IF v_got IS DISTINCT FROM 'del.ana@test.local Ana Away ms requested 30 t' THEN
    RAISE EXCEPTION 'E1 FAIL: Ana''s email is %', v_got;
  END IF;
  IF pg_temp.take(v_ana) IS NOT NULL THEN
    RAISE EXCEPTION 'E1 FAIL: the email can be taken twice';
  END IF;
  v_got := pg_temp.take(v_ben);
  IF v_got IS DISTINCT FROM 'del.ben@test.local Ben Back en requested 30 f' THEN
    RAISE EXCEPTION 'E1 FAIL: Ben''s email is %', v_got;
  END IF;
  RAISE NOTICE 'E1 PASS: starting a deletion queues one email';

  -- ===== E2 ===============================================================
  UPDATE auth.users SET updated_at = now() WHERE id = v_ana;
  IF pg_temp.take(v_ana) IS NOT NULL THEN
    RAISE EXCEPTION 'E2 FAIL: a refresh queued an email';
  END IF;
  PERFORM pg_temp.sign_in(v_ana);
  v_got := pg_temp.take(v_ana);
  IF v_got IS DISTINCT FROM 'del.ana@test.local Ana Away ms cancelled f' THEN
    RAISE EXCEPTION 'E2 FAIL: after signing in, Ana''s email is %', v_got;
  END IF;
  PERFORM pg_temp.sign_in(v_ana);
  IF pg_temp.take(v_ana) IS NOT NULL THEN
    RAISE EXCEPTION 'E2 FAIL: signing in to a live account queued an email';
  END IF;
  RAISE NOTICE 'E2 PASS: only a sign-in that cancels a deletion queues an email';

  -- ===== E3 ===============================================================
  PERFORM pg_temp.sign_in(v_ben);
  PERFORM pg_temp.take(v_ben);
  PERFORM pg_temp.start(v_ben);
  PERFORM pg_temp.sign_in(v_ben);
  v_got := pg_temp.take(v_ben);
  IF v_got IS DISTINCT FROM 'del.ben@test.local Ben Back en cancelled f' THEN
    RAISE EXCEPTION 'E3 FAIL: Ben''s emails are %', v_got;
  END IF;
  RAISE NOTICE 'E3 PASS: the latest step replaces an email not sent yet';

  -- ===== E4 ===============================================================
  PERFORM pg_temp.start(v_ben);
  UPDATE users SET deleted_at = NULL WHERE id = v_ben;
  IF pg_temp.take(v_ben) IS NOT NULL THEN
    RAISE EXCEPTION 'E4 FAIL: a deletion undone by hand is still emailed';
  END IF;
  IF EXISTS (SELECT 1 FROM account_deletion_emails WHERE user_id = v_ben) THEN
    RAISE EXCEPTION 'E4 FAIL: its row is still there';
  END IF;
  RAISE NOTICE 'E4 PASS: a deletion undone by hand sends nothing';

  -- ===== E5 ===============================================================
  PERFORM pg_temp.start(v_ana);
  PERFORM pg_temp.start(v_ben);
  UPDATE account_deletion_emails SET created_at = now() - interval '1 hour' WHERE user_id = v_ben;
  SELECT string_agg(name, ',') INTO v_got FROM claim_account_deletion_emails(1);
  IF v_got IS DISTINCT FROM 'Ben Back' THEN
    RAISE EXCEPTION 'E5 FAIL: one email at a time took %', v_got;
  END IF;
  v_got := pg_temp.take(v_helper);
  IF v_got IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM account_deletion_emails WHERE user_id = v_ana) THEN
    RAISE EXCEPTION 'E5 FAIL: asking for one user took another''s email';
  END IF;
  RAISE NOTICE 'E5 PASS: emails are taken oldest first, up to the limit';

  -- ===== E6 ===============================================================
  UPDATE users SET closed_at = now() WHERE id = v_ana;
  IF pg_temp.take(v_ana) IS NOT NULL THEN
    RAISE EXCEPTION 'E6 FAIL: a closed account is emailed';
  END IF;
  INSERT INTO account_deletion_emails (user_id, step) VALUES (v_ben, 'requested');
  DELETE FROM auth.users WHERE id = v_ben;
  IF EXISTS (SELECT 1 FROM account_deletion_emails) THEN
    RAISE EXCEPTION 'E6 FAIL: an email outlived its account';
  END IF;
  RAISE NOTICE 'E6 PASS: an account that is gone isn''t emailed by the queue';
END;
$$;

INSERT INTO account_deletion_emails (user_id, step)
  VALUES (test.account('del.cleo@test.local', 'Cleo', 'Client'), 'cancelled');
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id FROM users WHERE email = 'del.cleo@test.local'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    IF EXISTS (SELECT 1 FROM account_deletion_emails) THEN
      RAISE EXCEPTION 'E7 FAIL: a client reads the queue';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM claim_account_deletion_emails(1);
    RAISE EXCEPTION 'E7 FAIL: a client can take the emails';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'E7 PASS: clients have no access';
  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
