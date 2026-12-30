-- =============================================================================
-- Regression test: deleting an account for good (#1050):
-- account_deletion_blocker, the start_account_deletion trigger,
-- accounts_due_for_purge and purge_account.
--
-- Covers:
--   B1  setting deleted_at is refused for an owner, a platform admin, a
--       pending payment, an unprocessed refund and an upcoming entry, and
--       works once each is settled; other staff and a lapsed hold don't block
--   B2  starting a deletion withdraws an application never approved
--   S1  starting a deletion ends the user's sessions and no one else's. A
--       refresh (the session row changes, last_sign_in_at doesn't) leaves the
--       deletion running; signing in on day 29 cancels it, notes when, and the
--       purge passes the account by. The helper's access stays ended, and a
--       second deletion clears the note
--   D1  only accounts asked for 30 days ago or more are due, and the purge
--       refuses any other
--   P1  an account that never paid is deleted with its player; invitations to
--       its address go; an unpaid and a free attempt stay without a payer; a
--       prize it won keeps winner_entered_at, and is public without a name; its FIDE record stays; a
--       dependent's consent it once gave stays without its name
--   P2  an account that paid is closed: the player is gone, the row stays with
--       no address, it can't be reactivated, its address can sign up again,
--       and the payment still names it. It stays due until the login is
--       deleted, and is deleted once its paid attempt is gone
--   P3  an account with a refund that started later is listed as blocked, last,
--       and the purge refuses it
--
-- Runs inside a transaction that ROLLBACKs. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

-- The test moves a tournament into the past after someone has paid for it.
ALTER TABLE tournaments DISABLE TRIGGER guard_paid_fields;

CREATE FUNCTION pg_temp.refused(p_sql text, p_code text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'FAIL: % was not refused with %', p_sql, p_code;
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE p_code || '%' THEN RAISE; END IF;
END;
$$;

CREATE FUNCTION pg_temp.start(p_user uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT format('UPDATE users SET deleted_at = now() WHERE id = %L', p_user);
$$;

DO $$
DECLARE
  v_owner   uuid := test.account('purge.owner@test.local', 'Olu', 'Owner');
  v_admin   uuid := test.admin();
  v_free    uuid := test.account('purge.free@gmail.com', 'Fay', 'Free');
  v_paid    uuid := test.account('purge.paid@test.local', 'Pat', 'Paid');
  v_later   uuid := test.account('purge.later@test.local', 'Lou', 'Later');
  v_new     uuid;
  v_dep     uuid := test.dependent('Dee', 'Dependent');
  v_org     uuid := test.organization('Purge Org', true, v_owner);
  v_app     uuid := test.organization('Purge Applicant', false, v_free);
  v_past    uuid;
  v_next    uuid;
  v_reg     uuid;
  v_attempt uuid;
  v_payment bigint;
  v_refund  integer;
  v_prize   uuid;
  v_count   integer;
  v_text    text;
  v_row     record;
BEGIN
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_owner, id FROM roles WHERE name = 'owner' AND scope = 'organization'
  ON CONFLICT DO NOTHING;
  INSERT INTO organization_staff (organization_id, user_id, role_id)
  SELECT v_org, v_free, id FROM roles WHERE name = 'admin' AND scope = 'organization';

  INSERT INTO tournaments (
    organization_id, name, slug, venue_name, venue_state, venue_city, start_date, end_date,
    registration_deadline, time_control_category, rounds, format, base_minutes,
    increment_seconds, max_participants, status, published_at, registration_closed_at
  )
  SELECT v_org, n, lower(replace(n, ' ', '-')), 'Venue', 'Penang', 'George Town',
         current_date + d, current_date + d, now() - interval '50 days',
         'rapid', 7, 'swiss', 15, 0, 50, 'published', now() - interval '90 days', now() - interval '50 days'
  FROM (VALUES ('Purge Past', -40), ('Purge Next', 40)) AS x(n, d);
  SELECT id INTO v_past FROM tournaments WHERE slug = 'purge-past';
  SELECT id INTO v_next FROM tournaments WHERE slug = 'purge-next';

  -- ===== B1 ===============================================================
  PERFORM pg_temp.refused(pg_temp.start(v_owner), 'ACCOUNT_OWNS_ORGANIZATION');
  PERFORM pg_temp.refused(pg_temp.start(v_admin), 'ACCOUNT_HAS_GLOBAL_ROLE');

  v_reg := (test.create_registration_with_payment(test.pid(v_paid), v_next, 'standard', 5000)->>'registration_id')::uuid;
  SELECT p.checkout_attempt_id, p.id INTO v_attempt, v_payment
  FROM registrations r JOIN payments p ON p.id = r.current_payment_id WHERE r.id = v_reg;
  PERFORM pg_temp.refused(pg_temp.start(v_paid), 'ACCOUNT_HAS_PENDING_PAYMENT');
  PERFORM test.lapse_hold(v_reg);
  IF account_deletion_blocker(v_paid) IS NOT NULL THEN
    RAISE EXCEPTION 'B1 FAIL: a lapsed hold blocks with %', account_deletion_blocker(v_paid);
  END IF;
  PERFORM settle_checkout_attempt(v_attempt, true, 5000);
  PERFORM pg_temp.refused(pg_temp.start(v_paid), 'ACCOUNT_HAS_UPCOMING_ENTRY');
  -- Let the tournament pass.
  UPDATE tournaments SET start_date = current_date - 5, end_date = current_date - 5 WHERE id = v_next;
  IF account_deletion_blocker(v_paid) IS NOT NULL OR account_deletion_blocker(v_free) IS NOT NULL THEN
    RAISE EXCEPTION 'B1 FAIL: a past entry or a staff role blocks';
  END IF;
  RAISE NOTICE 'B1 PASS: unsettled business refuses a deletion';

  -- ---- what the account that never paid holds -----------------------------
  INSERT INTO fide_players (id, name) VALUES (99000001, 'Free, Fay');
  UPDATE players SET fide_id = 99000001, fide_rating_verified = true WHERE user_id = v_free;
  INSERT INTO organization_invitations (organization_id, email, role_id, token_hash, expires_at, invited_by)
  SELECT v_org, 'purgefree+x@gmail.com', id, test.id_hash('purge-token'), now() + interval '1 day', v_owner
  FROM roles WHERE name = 'admin' AND scope = 'organization';
  INSERT INTO sensitive_data_consents (player_id, category, version, granted_by, on_behalf_basis)
  VALUES (v_dep, 'health', '2026-01-01', v_free, 'minor');
  INSERT INTO checkout_attempts (tournament_id, payer_user_id, status, total_gross_cents, due_at, paid_at)
  VALUES (v_past, v_free, 'failed', 5000, now() - interval '50 days', NULL),
         (v_past, v_free, 'paid', 0, now() - interval '50 days', now() - interval '50 days');
  WITH c AS (
    INSERT INTO tournament_prize_categories (tournament_id, name, sort_order)
    VALUES (v_past, 'Open', 0) RETURNING id
  )
  INSERT INTO tournament_prizes (tournament_id, category_id, placement, cash_cents, winner, winner_entered_at, winner_entered_by)
  SELECT v_past, id, 1, 10000, test.pid(v_free), now(), v_owner FROM c
  RETURNING id INTO v_prize;

  -- ===== B2 ===============================================================
  EXECUTE pg_temp.start(v_free);
  EXECUTE pg_temp.start(v_paid);
  EXECUTE pg_temp.start(v_later);
  IF (SELECT deleted_at FROM organizations WHERE id = v_app) IS NULL THEN
    RAISE EXCEPTION 'B2 FAIL: the application is still under review';
  END IF;
  RAISE NOTICE 'B2 PASS: an application goes with its applicant';

  -- ===== D1 ===============================================================
  UPDATE users SET deleted_at = now() - interval '29 days' WHERE id IN (v_free, v_paid, v_later);
  IF EXISTS (SELECT 1 FROM accounts_due_for_purge(100)) THEN
    RAISE EXCEPTION 'D1 FAIL: an account is due before day 30';
  END IF;
  PERFORM pg_temp.refused(format('SELECT purge_account(%L)', v_free), 'ACCOUNT_NOT_DUE');
  PERFORM pg_temp.refused(format('SELECT purge_account(%L)', v_owner), 'ACCOUNT_NOT_DUE');
  UPDATE users SET deleted_at = now() - interval '30 days' WHERE id IN (v_paid, v_later);
  UPDATE users SET deleted_at = now() - interval '31 days' WHERE id = v_free;
  SELECT count(*) INTO v_count FROM accounts_due_for_purge(100) WHERE blocked_by IS NULL;
  IF v_count <> 3 THEN RAISE EXCEPTION 'D1 FAIL: % of 3 accounts are due', v_count; END IF;
  RAISE NOTICE 'D1 PASS: accounts are due from day 30';

  -- ===== P1 ===============================================================
  v_text := purge_account(v_free);
  IF v_text <> 'deleted' OR EXISTS (SELECT 1 FROM auth.users WHERE id = v_free)
     OR EXISTS (SELECT 1 FROM players WHERE user_id = v_free) THEN
    RAISE EXCEPTION 'P1 FAIL: the account is %', v_text;
  END IF;
  IF EXISTS (SELECT 1 FROM organization_invitations WHERE email = 'purgefree+x@gmail.com')
     OR (SELECT count(*) FROM checkout_attempts WHERE tournament_id = v_past AND payer_user_id IS NULL) <> 2 THEN
    RAISE EXCEPTION 'P1 FAIL: an invitation stays, or an attempt went';
  END IF;
  SELECT winner, winner_entered_by, winner_entered_at INTO v_row FROM tournament_prizes WHERE id = v_prize;
  IF v_row.winner IS NOT NULL OR v_row.winner_entered_by IS NOT NULL OR v_row.winner_entered_at IS NULL THEN
    RAISE EXCEPTION 'P1 FAIL: the prize says %', v_row;
  END IF;
  SELECT * INTO v_row FROM public_tournament_winners(v_past) WHERE prize_id = v_prize;
  IF NOT FOUND OR v_row.player_id IS NOT NULL OR v_row.first_name IS NOT NULL THEN
    RAISE EXCEPTION 'P1 FAIL: the public winners say %', v_row;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM fide_players WHERE id = 99000001) THEN
    RAISE EXCEPTION 'P1 FAIL: the FIDE record is gone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM sensitive_data_consents WHERE player_id = v_dep AND granted_by IS NULL) THEN
    RAISE EXCEPTION 'P1 FAIL: the dependent''s consent is gone';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE concat(old_data::text, new_data::text) LIKE '%purge.free@%') THEN
    RAISE EXCEPTION 'P1 FAIL: the audit history still has the address';
  END IF;
  RAISE NOTICE 'P1 PASS: an account that never paid is deleted';

  -- ===== P2 ===============================================================
  v_text := purge_account(v_paid);
  SELECT * INTO v_row FROM users WHERE id = v_paid;
  IF v_text <> 'closed' OR v_row.closed_at IS NULL OR v_row.email LIKE 'purge.paid%'
     OR EXISTS (SELECT 1 FROM players WHERE user_id = v_paid) THEN
    RAISE EXCEPTION 'P2 FAIL: the account is %: %', v_text, v_row;
  END IF;
  IF (SELECT payer_user_id FROM checkout_attempts WHERE id = v_attempt) IS DISTINCT FROM v_paid
     OR (SELECT player_id FROM registrations WHERE id = v_reg) IS NOT NULL THEN
    RAISE EXCEPTION 'P2 FAIL: the payment lost its payer, or the entry kept its player';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE concat(old_data::text, new_data::text) LIKE '%purge.paid@%') THEN
    RAISE EXCEPTION 'P2 FAIL: the audit history still has the address';
  END IF;

  UPDATE auth.users SET last_sign_in_at = now() WHERE id = v_paid;
  IF (SELECT deleted_at FROM users WHERE id = v_paid) IS NULL THEN
    RAISE EXCEPTION 'P2 FAIL: signing in brought a closed account back';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM accounts_due_for_purge(100) WHERE user_id = v_paid AND player_id IS NULL)
     OR purge_account(v_paid) <> 'closed' THEN
    RAISE EXCEPTION 'P2 FAIL: a closed account with a login isn''t taken again';
  END IF;
  UPDATE auth.users SET deleted_at = now(), email = 'gone' WHERE id = v_paid;
  IF EXISTS (SELECT 1 FROM accounts_due_for_purge(100) WHERE user_id = v_paid) THEN
    RAISE EXCEPTION 'P2 FAIL: a closed account is still due after its login went';
  END IF;
  v_new := test.account('purge.paid@test.local', 'Pat', 'Paid');
  IF v_new = v_paid THEN RAISE EXCEPTION 'P2 FAIL: the new account is the old one'; END IF;

  UPDATE checkout_attempts SET payer_user_id = NULL WHERE id = v_attempt;
  IF NOT EXISTS (SELECT 1 FROM accounts_due_for_purge(100) WHERE user_id = v_paid)
     OR purge_account(v_paid) <> 'deleted' THEN
    RAISE EXCEPTION 'P2 FAIL: a shell with no paid attempt isn''t deleted';
  END IF;
  RAISE NOTICE 'P2 PASS: an account that has paid is closed, then deleted with its records';

  -- ===== S1 ===============================================================
  v_new := test.account('purge.back@test.local', 'Bea', 'Back');
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship,
                             basis, authorisation_method)
    VALUES (v_later, test.pid(v_new), 'carer', 'authorised', 'guardian_attestation');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
    VALUES (gen_random_uuid(), v_new, now(), now()),
           (gen_random_uuid(), v_new, now(), now()),
           (gen_random_uuid(), v_later, now(), now());
  EXECUTE pg_temp.start(v_new);
  SELECT string_agg(user_id::text, ',') INTO v_text FROM auth.sessions WHERE user_id IN (v_new, v_later);
  IF v_text IS DISTINCT FROM v_later::text THEN
    RAISE EXCEPTION 'S1 FAIL: the sessions left are %', v_text;
  END IF;
  UPDATE users SET deleted_at = now() - interval '29 days' WHERE id = v_new;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (gen_random_uuid(), v_new, now(), now());
  UPDATE auth.sessions SET updated_at = now() WHERE user_id = v_new;
  UPDATE auth.users SET updated_at = now() WHERE id = v_new;
  IF (SELECT deleted_at FROM users WHERE id = v_new) IS NULL THEN
    RAISE EXCEPTION 'S1 FAIL: a refresh cancelled the deletion';
  END IF;
  UPDATE auth.users SET last_sign_in_at = now() WHERE id = v_new;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = v_new AND deleted_at IS NULL AND deletion_cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'S1 FAIL: signing in on day 29 didn''t cancel the deletion and note it';
  END IF;
  IF EXISTS (SELECT 1 FROM accounts_due_for_purge(100) WHERE user_id = v_new) THEN
    RAISE EXCEPTION 'S1 FAIL: an account that came back is due';
  END IF;
  PERFORM pg_temp.refused(format('SELECT purge_account(%L)', v_new), 'ACCOUNT_');
  IF EXISTS (SELECT 1 FROM guardianships WHERE dependent_player_id = test.pid(v_new) AND status = 'active') THEN
    RAISE EXCEPTION 'S1 FAIL: the helper''s access came back';
  END IF;
  EXECUTE pg_temp.start(v_new);
  IF (SELECT deletion_cancelled_at FROM users WHERE id = v_new) IS NOT NULL THEN
    RAISE EXCEPTION 'S1 FAIL: a second deletion keeps the note of the first';
  END IF;
  RAISE NOTICE 'S1 PASS: a deletion signs the user out, and only a sign-in cancels it';

  -- ===== P3 ===============================================================
  v_reg := (test.create_registration_with_payment(test.pid(v_later), v_past, 'standard', 5000)->>'registration_id')::uuid;
  SELECT r.current_payment_id, p.checkout_attempt_id INTO v_payment, v_attempt
  FROM registrations r JOIN payments p ON p.id = r.current_payment_id WHERE r.id = v_reg;
  PERFORM settle_checkout_attempt(v_attempt, true, 5000);
  INSERT INTO refunds (registration_id, payment_id, reason) VALUES (v_reg, v_payment, 'tournament_cancelled');
  v_new := test.account('purge.ready@test.local', 'Rae', 'Ready');
  EXECUTE pg_temp.start(v_new);
  UPDATE users SET deleted_at = now() - interval '30 days' WHERE id = v_new;
  SELECT string_agg(COALESCE(blocked_by, 'ready'), ',') INTO v_text FROM accounts_due_for_purge(100);
  IF v_text IS DISTINCT FROM 'ready,ACCOUNT_HAS_PENDING_REFUND' THEN
    RAISE EXCEPTION 'P3 FAIL: the job would see %', v_text;
  END IF;
  PERFORM pg_temp.refused(format('SELECT purge_account(%L)', v_later), 'ACCOUNT_IN_FLIGHT: ACCOUNT_HAS_PENDING_REFUND');
  RAISE NOTICE 'P3 PASS: an account with money in flight waits';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
