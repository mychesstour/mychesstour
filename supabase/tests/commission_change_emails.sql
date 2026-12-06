-- =============================================================================
-- DB regression test for the commission change email queue (#858,
-- 20261207090200_commission_change_emails.sql):
--   E1  scheduling a change queues one email per owner and admin of an
--       approved organization: each address once, members and other
--       organizations left out
--   E2  a change written with no created_by queues nothing
--   E3  claiming returns each email once, with the new rate, the rate before
--       it and the effective date; an abandoned claim can be claimed again
--   E4  cancelling drops announcements nobody has been sent and queues a
--       cancellation for everyone who was; an announcement of a cancelled
--       change is never claimed
--   E5  clients can't claim
--
-- The queue is shared with whatever the database already holds (the staging
-- seed's organizers are recipients too), so assertions look only at this
-- test's own addresses (@cce.test).
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs, so it
-- persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.queued(p_change uuid, p_kind commission_change_email_kind)
RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(lower(email), ',' ORDER BY lower(email)), '')
    FROM commission_change_emails
   WHERE change_id = p_change AND kind = p_kind AND email ILIKE '%@cce.test';
$$;

DO $$
DECLARE
  v_admin      uuid;
  v_owner_a    uuid;
  v_admin_a    uuid;
  v_member_a   uuid;
  v_both       uuid;
  v_pending    uuid;
  v_gone       uuid;
  v_org_a      uuid;
  v_org_b      uuid;
  v_org_p      uuid;
  v_org_d      uuid;
  v_owner_role integer;
  v_admin_role integer;
  v_member_role integer;
  v_change     commission_rates;
  v_silent     uuid;
  v_row        record;
  v_count      integer;
  v_ids        text[];
BEGIN
  DELETE FROM commission_change_emails;
  DELETE FROM commission_rates;
  INSERT INTO commission_rates (rate, effective_at) VALUES (8, now() - interval '1 year');

  SELECT id INTO v_owner_role  FROM roles WHERE name = 'owner';
  SELECT id INTO v_admin_role  FROM roles WHERE name = 'admin';
  SELECT id INTO v_member_role FROM roles WHERE name = 'member';

  INSERT INTO users (email, first_name, last_name) VALUES ('platform@cce.test', 'Platform', 'Admin') RETURNING id INTO v_admin;
  INSERT INTO user_global_roles (user_id, role_id)
    SELECT v_admin, id FROM roles WHERE name = 'platform_admin';

  INSERT INTO users (email, first_name, last_name) VALUES ('Owner.A@cce.test', 'Aina', 'Owner') RETURNING id INTO v_owner_a;
  INSERT INTO users (email, first_name, last_name) VALUES ('admin.a@cce.test', 'Badrul', 'Admin') RETURNING id INTO v_admin_a;
  INSERT INTO users (email, first_name, last_name) VALUES ('member.a@cce.test', 'Chong', 'Member') RETURNING id INTO v_member_a;
  INSERT INTO users (email, first_name, last_name) VALUES ('both@cce.test', 'Devi', 'Both') RETURNING id INTO v_both;
  INSERT INTO users (email, first_name, last_name) VALUES ('pending.owner@cce.test', 'Eng', 'Pending') RETURNING id INTO v_pending;
  INSERT INTO users (email, first_name, last_name, deleted_at) VALUES ('gone@cce.test', 'Faiz', 'Gone', now()) RETURNING id INTO v_gone;

  INSERT INTO organizations (name, approval_status) VALUES ('CCE ORG A', 'approved') RETURNING id INTO v_org_a;
  INSERT INTO organizations (name, approval_status) VALUES ('CCE ORG B', 'approved') RETURNING id INTO v_org_b;
  INSERT INTO organizations (name) VALUES ('CCE ORG PENDING') RETURNING id INTO v_org_p;
  INSERT INTO organizations (name, approval_status, deleted_at) VALUES ('CCE ORG DELETED', 'approved', now()) RETURNING id INTO v_org_d;

  INSERT INTO organization_memberships (organization_id, user_id, role_id) VALUES
    (v_org_a, v_owner_a,  v_owner_role),
    (v_org_a, v_admin_a,  v_admin_role),
    (v_org_a, v_member_a, v_member_role),
    (v_org_a, v_both,     v_admin_role),
    (v_org_b, v_both,     v_owner_role),
    (v_org_b, v_gone,     v_admin_role),
    (v_org_p, v_pending,  v_owner_role),
    (v_org_d, v_member_a, v_owner_role);

  -- ===== E1: scheduling queues owners and admins of approved orgs, once ====
  v_change := schedule_commission_change(7, NULL, v_admin);
  IF pg_temp.queued(v_change.id, 'scheduled') <> 'admin.a@cce.test,both@cce.test,owner.a@cce.test' THEN
    RAISE EXCEPTION 'E1 FAIL: queued %', pg_temp.queued(v_change.id, 'scheduled');
  END IF;
  IF (SELECT recipient_name FROM commission_change_emails
       WHERE change_id = v_change.id AND lower(email) = 'owner.a@cce.test') <> 'Aina' THEN
    RAISE EXCEPTION 'E1 FAIL: the recipient name was not kept';
  END IF;
  RAISE NOTICE 'E1 PASS — owners and admins of approved organizations, each address once';

  -- ===== E2: no created_by, no emails ======================================
  INSERT INTO commission_rates (rate, effective_at) VALUES (6, now()) RETURNING id INTO v_silent;
  IF EXISTS (SELECT 1 FROM commission_change_emails WHERE change_id = v_silent) THEN
    RAISE EXCEPTION 'E2 FAIL: a change with no created_by queued emails';
  END IF;
  DELETE FROM commission_rates WHERE id = v_silent;
  RAISE NOTICE 'E2 PASS — a change written straight into the table is not announced';

  -- ===== E3: claiming ======================================================
  v_count := 0;
  FOR v_row IN SELECT * FROM claim_commission_change_emails(1000) LOOP
    IF v_row.email ILIKE '%@cce.test' THEN
      v_count := v_count + 1;
      IF v_row.kind <> 'scheduled' OR v_row.rate <> 7 OR v_row.previous_rate <> 8
         OR v_row.effective_at <> v_change.effective_at OR v_row.change_id <> v_change.id THEN
        RAISE EXCEPTION 'E3 FAIL: claimed %', row_to_json(v_row);
      END IF;
    END IF;
  END LOOP;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'E3 FAIL: claimed % of this test''s 3 emails', v_count;
  END IF;
  IF EXISTS (SELECT 1 FROM claim_commission_change_emails(1000) WHERE email ILIKE '%@cce.test') THEN
    RAISE EXCEPTION 'E3 FAIL: a claimed email was claimed again';
  END IF;
  IF (SELECT count(*) FROM claim_commission_change_emails(1)) > 1 THEN
    RAISE EXCEPTION 'E3 FAIL: the limit was ignored';
  END IF;

  UPDATE commission_change_emails SET sent_at = now()
   WHERE change_id = v_change.id AND lower(email) IN ('owner.a@cce.test', 'admin.a@cce.test');
  UPDATE commission_change_emails SET claimed_at = now() - interval '61 minutes'
   WHERE change_id = v_change.id AND lower(email) = 'both@cce.test';
  SELECT array_agg(lower(email)) INTO v_ids
    FROM claim_commission_change_emails(1000) WHERE email ILIKE '%@cce.test';
  IF v_ids IS DISTINCT FROM ARRAY['both@cce.test'] THEN
    RAISE EXCEPTION 'E3 FAIL: after one abandoned claim, claimed %', v_ids;
  END IF;
  RAISE NOTICE 'E3 PASS — each email is claimed once with its rates and date; an abandoned claim comes back';

  -- ===== E4: cancelling ====================================================
  UPDATE commission_change_emails SET sent_at = now()
   WHERE change_id = v_change.id AND lower(email) = 'both@cce.test';
  v_change := schedule_commission_change(9, now() + interval '30 days', v_admin);
  UPDATE commission_change_emails SET sent_at = now()
   WHERE change_id = v_change.id AND lower(email) = 'owner.a@cce.test';
  UPDATE commission_change_emails SET claimed_at = now() - interval '2 hours'
   WHERE change_id = v_change.id AND lower(email) = 'both@cce.test';
  PERFORM cancel_commission_change(v_change.id, v_admin);

  IF pg_temp.queued(v_change.id, 'scheduled') <> 'both@cce.test,owner.a@cce.test' THEN
    RAISE EXCEPTION 'E4 FAIL: announcements left after cancelling: %', pg_temp.queued(v_change.id, 'scheduled');
  END IF;
  IF pg_temp.queued(v_change.id, 'cancelled') <> 'both@cce.test,owner.a@cce.test' THEN
    RAISE EXCEPTION 'E4 FAIL: cancellations queued for %', pg_temp.queued(v_change.id, 'cancelled');
  END IF;
  FOR v_row IN SELECT * FROM claim_commission_change_emails(1000) WHERE email ILIKE '%@cce.test' LOOP
    IF v_row.kind <> 'cancelled' THEN
      RAISE EXCEPTION 'E4 FAIL: claimed an announcement of a cancelled change: %', row_to_json(v_row);
    END IF;
    IF v_row.rate <> 9 OR v_row.previous_rate <> 7 THEN
      RAISE EXCEPTION 'E4 FAIL: cancellation rates % / %', v_row.rate, v_row.previous_rate;
    END IF;
  END LOOP;
  RAISE NOTICE 'E4 PASS — a cancellation reaches only those who were told, and stops the rest';

  -- ===== E5: clients can't claim ===========================================
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM claim_commission_change_emails(1);
    RAISE EXCEPTION 'E5 FAIL: authenticated could claim emails';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'E5 PASS — only the server can claim';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
