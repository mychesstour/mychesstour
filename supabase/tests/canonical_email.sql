-- =============================================================================
-- Regression test for one account per mailbox (#286).
--
-- Covers:
--   E1  canonical_email(): case and whitespace, +tags on any domain, Gmail dots
--       and googlemail.com, and what it leaves alone
--   E2  a new account stores the canonical address, generated from email
--       (#1001): First.Last+tag@gmail.com is stored as firstlast@gmail.com
--   E3  moving an account onto a +tag or dotted Gmail variant of an active
--       account is refused by the unique index
--   E4  signing up through auth.users with a variant fails in handle_new_user,
--       and leaves no auth row
--   E5  a deactivated account keeps its mailbox: a variant can't sign up
--       while the account exists
--   E6  email_canonical is a generated column that refuses writes (#1001);
--       changing the email recomputes it, so an account can't move onto a
--       taken mailbox; the email is stored lower-cased
--   E7  email_registered() answers for variants and for deactivated accounts,
--       and is executable by service_role only
--   E8  signing in to a deactivated account brings it back (#1051): a new
--       auth.users.last_sign_in_at clears deleted_at; another change to the
--       auth user doesn't, and no one else's account moves
--   E9  reads: a user sees their own account, but not once it is
--       deactivated; a deactivated account's player is hidden from the
--       public and from its owner; an admin holding platform.user.read sees
--       both of each
--
-- HOW TO RUN: paste into the Supabase SQL editor AFTER applying the current
-- migrations. Runs inside a transaction that ROLLBACKs. A failing assertion
-- RAISEs; on success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_a      uuid;
  v_b      uuid;
  v_mailbox uuid;
  v_auth   uuid := gen_random_uuid();
  v_canon  text;
  v_raised boolean;
  v_admin  uuid;
  v_dependent uuid;
  v_count  integer;
  v_hidden integer;
BEGIN
  -- ---- E1 ------------------------------------------------------------------
  IF canonical_email('  Test@Gmail.com ') <> 'test@gmail.com' THEN
    RAISE EXCEPTION 'E1 FAILED: case and whitespace';
  END IF;
  IF canonical_email('test+123@gmail.com') <> 'test@gmail.com' THEN
    RAISE EXCEPTION 'E1 FAILED: gmail +tag';
  END IF;
  IF canonical_email('t.e.s.t+promo@googlemail.com') <> 'test@gmail.com' THEN
    RAISE EXCEPTION 'E1 FAILED: googlemail dots and +tag';
  END IF;
  IF canonical_email('first.last+news@outlook.com') <> 'first.last@outlook.com' THEN
    RAISE EXCEPTION 'E1 FAILED: +tag dropped but dots kept off Gmail, got %',
      canonical_email('first.last+news@outlook.com');
  END IF;
  IF canonical_email('a+b+c@club.my') <> 'a@club.my' THEN
    RAISE EXCEPTION 'E1 FAILED: everything from the first +';
  END IF;
  IF canonical_email('+only@club.my') <> '+only@club.my' THEN
    RAISE EXCEPTION 'E1 FAILED: a local part that starts with + is kept';
  END IF;
  IF canonical_email('first-last@yahoo.com') <> 'first-last@yahoo.com' THEN
    RAISE EXCEPTION 'E1 FAILED: hyphens are not sub-addresses';
  END IF;
  IF canonical_email('not-an-email') <> 'not-an-email' THEN
    RAISE EXCEPTION 'E1 FAILED: no @';
  END IF;
  IF canonical_email(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'E1 FAILED: NULL in, NULL out';
  END IF;

  -- ---- E2 ------------------------------------------------------------------
  v_a := test.account('mailbox.one@gmail.com', 'Mail', 'Box');
  SELECT email_canonical INTO v_canon FROM users WHERE id = v_a;
  IF v_canon IS DISTINCT FROM 'mailboxone@gmail.com' THEN
    RAISE EXCEPTION 'E2 FAILED: expected mailboxone@gmail.com, got %', v_canon;
  END IF;
  v_b := test.account('First.Last+tag@gmail.com', 'First', 'Last');
  SELECT email_canonical INTO v_canon FROM users WHERE id = v_b;
  IF v_canon IS DISTINCT FROM 'firstlast@gmail.com' THEN
    RAISE EXCEPTION 'E2 FAILED: expected firstlast@gmail.com, got %', v_canon;
  END IF;
  IF (SELECT attgenerated FROM pg_attribute
       WHERE attrelid = 'users'::regclass AND attname = 'email_canonical') <> 's' THEN
    RAISE EXCEPTION 'E2 FAILED: users.email_canonical is not a stored generated column';
  END IF;
  DELETE FROM auth.users WHERE id = v_b;

  -- ---- E3 ------------------------------------------------------------------
  v_b := test.account('someone.else@club.my', 'Some', 'One');
  v_raised := false;
  BEGIN
    UPDATE users SET email = 'mailboxone+2@gmail.com' WHERE id = v_b;
  EXCEPTION WHEN unique_violation THEN
    v_raised := true;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'E3 FAILED: +tag variant accepted';
  END IF;

  v_raised := false;
  BEGIN
    UPDATE users SET email = 'mail.box.one@googlemail.com' WHERE id = v_b;
  EXCEPTION WHEN unique_violation THEN
    v_raised := true;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'E3 FAILED: googlemail variant accepted';
  END IF;

  -- ---- E4 ------------------------------------------------------------------
  v_raised := false;
  BEGIN
    INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (v_auth, 'm.a.i.l.b.o.x.o.n.e+signup@gmail.com',
              '{"first_name":"Mail","last_name":"Box","date_of_birth":"1990-01-01"}'::jsonb);
  EXCEPTION WHEN unique_violation THEN
    v_raised := true;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'E4 FAILED: auth signup with a variant was not refused by handle_new_user';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_auth) THEN
    RAISE EXCEPTION 'E4 FAILED: the refused auth row survived';
  END IF;

  -- ---- E5 ------------------------------------------------------------------
  v_mailbox := v_a;
  UPDATE users SET deleted_at = now() WHERE id = v_mailbox;
  v_raised := false;
  BEGIN
    PERFORM test.account('mailboxone+back@gmail.com', 'Mail', 'Box', gen_random_uuid());
  EXCEPTION WHEN unique_violation THEN
    v_raised := true;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'E5 FAILED: a deactivated account''s mailbox signed up again';
  END IF;
  UPDATE users SET deleted_at = NULL WHERE id = v_mailbox;

  -- ---- E6 ------------------------------------------------------------------
  v_a := test.account('grandfathered@club.my', 'Grand', 'Father', gen_random_uuid());

  v_raised := false;
  BEGIN
    UPDATE users SET email_canonical = 'someone.else@club.my' WHERE id = v_a;
  EXCEPTION WHEN generated_always THEN
    v_raised := true;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'E6 FAILED: email_canonical accepted a direct write';
  END IF;

  v_raised := false;
  BEGIN
    UPDATE users SET email = 'mailboxone+moved@gmail.com' WHERE id = v_a;
  EXCEPTION WHEN unique_violation THEN
    v_raised := true;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'E6 FAILED: an account moved onto a taken mailbox';
  END IF;

  UPDATE users SET email = 'Grand.Father+x@Club.MY' WHERE id = v_a;
  IF (SELECT email FROM users WHERE id = v_a) <> 'grand.father+x@club.my' THEN
    RAISE EXCEPTION 'E6 FAILED: an email was stored with capitals';
  END IF;
  IF (SELECT email_canonical FROM users WHERE id = v_a) <> 'grand.father@club.my' THEN
    RAISE EXCEPTION 'E6 FAILED: changing the email did not recompute the canonical address';
  END IF;

  -- ---- E7 ------------------------------------------------------------------
  IF NOT email_registered('M.A.I.L.B.O.X.O.N.E+q@googlemail.com') THEN
    RAISE EXCEPTION 'E7 FAILED: a variant of an active account is not reported';
  END IF;
  IF email_registered('someone-new@gmail.com') THEN
    RAISE EXCEPTION 'E7 FAILED: an unused mailbox is reported';
  END IF;
  UPDATE users SET deleted_at = now() WHERE id = v_mailbox;
  IF NOT email_registered('mailboxone@gmail.com') THEN
    RAISE EXCEPTION 'E7 FAILED: a deactivated account is not reported';
  END IF;

  IF has_function_privilege('anon', 'email_registered(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'email_registered(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'E7 FAILED: email_registered is executable by anon or authenticated';
  END IF;
  IF NOT has_function_privilege('service_role', 'email_registered(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'E7 FAILED: email_registered is not executable by service_role';
  END IF;

  -- ---- E8 ------------------------------------------------------------------
  -- v_mailbox is deactivated by E7; so is v_b, whose sign-in doesn't happen.
  UPDATE users SET deleted_at = now() WHERE id = v_b;
  UPDATE auth.users SET raw_user_meta_data = '{"note":"edited"}'::jsonb WHERE id = v_mailbox;
  IF (SELECT deleted_at FROM users WHERE id = v_mailbox) IS NULL THEN
    RAISE EXCEPTION 'E8 FAILED: a change other than a sign-in reactivated the account';
  END IF;
  UPDATE auth.users SET last_sign_in_at = now() WHERE id = v_mailbox;
  IF (SELECT deleted_at FROM users WHERE id = v_mailbox) IS NOT NULL THEN
    RAISE EXCEPTION 'E8 FAILED: signing in did not reactivate the account';
  END IF;
  IF (SELECT deleted_at FROM users WHERE id = v_b) IS NULL THEN
    RAISE EXCEPTION 'E8 FAILED: another user''s account was reactivated';
  END IF;
  IF has_function_privilege('anon', 'reactivate_account_on_sign_in()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'reactivate_account_on_sign_in()', 'EXECUTE') THEN
    RAISE EXCEPTION 'E8 FAILED: the trigger function is executable by a client role';
  END IF;

  -- ---- E9 ------------------------------------------------------------------
  -- v_mailbox is live again after E8; v_b is still deactivated.
  v_admin := test.admin();
  INSERT INTO players (first_name, last_name) VALUES ('No', 'Account') RETURNING id INTO v_dependent;
  SET LOCAL ROLE anon;
  SELECT count(*), count(*) FILTER (WHERE user_id = v_b) INTO v_count, v_hidden
    FROM players WHERE user_id IN (v_mailbox, v_b) OR id = v_dependent;
  RESET ROLE;
  IF v_count <> 2 OR v_hidden <> 0 THEN
    RAISE EXCEPTION 'E9 FAILED: the public reads % players, % of a deactivated account', v_count, v_hidden;
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_mailbox, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM users WHERE id IN (v_mailbox, v_b);
  RESET ROLE;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'E9 FAILED: a live account reads % rows, not its own', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT (SELECT count(*) FROM users WHERE id IN (v_mailbox, v_b))
       + (SELECT count(*) FROM players WHERE user_id = v_b) INTO v_count;
  RESET ROLE;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'E9 FAILED: a deactivated account reads % rows', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT (SELECT count(*) FROM users WHERE id IN (v_mailbox, v_b))
       + (SELECT count(*) FROM players WHERE user_id IN (v_mailbox, v_b)) INTO v_count;
  RESET ROLE;
  IF v_count <> 4 THEN
    RAISE EXCEPTION 'E9 FAILED: the admin reads % of the 2 accounts and 2 players', v_count;
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
