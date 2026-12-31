-- =============================================================================
-- Retention of business verification documents (#1118):
--   D1 organization_documents_due_for_purge lists the documents of an
--      organization that never published a tournament, deleted over 30 days
--      ago; not one deleted a day short of it, one still live, or one
--      deleted with no documents
--   D2 a payout not processed yet, on the organization's tournament or paid
--      to it as recipient, holds its documents back; once processed they are
--      due
--   D3 p_limit caps organizations, not documents, the longest overdue first
--   D4 hard-deleting an organization takes its document rows with it
--   D5 clients can't call the function
--   D6 a rejected application's documents are due 30 days after the
--      rejection; not sooner, not while pending or approved, and not once it
--      is sent again; a rejection 30 days ago beats a recent deletion
--   D7 an organization that published a tournament keeps them 6 months
--   D8 an open chargeback on one of its tournaments holds them back
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.expect_error(p_label text, p_err text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_err IS NULL OR p_err NOT LIKE p_like THEN
    RAISE EXCEPTION '% FAIL: expected %, got %', p_label, p_like, COALESCE(p_err, 'no error');
  END IF;
END $$;

CREATE FUNCTION pg_temp.tournament(p_org uuid, p_name text, p_fee integer) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_t uuid;
BEGIN
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    p_org, p_name, 'Venue', 'Selangor', 'Shah Alam',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'pm-' || gen_random_uuid(), now() - interval '1 day', now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents) VALUES (v_t, 1, 'standard', p_fee);
  RETURN v_t;
END $$;

CREATE FUNCTION pg_temp.checkout(p_payer uuid, p_t uuid, VARIADIC p_players uuid[]) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT start_checkout(p_payer, p_t,
    (SELECT jsonb_agg(jsonb_build_object('player_id', p, 'entry_fee_id', 1)) FROM unnest(p_players) p));
$$;

-- Moves an attempt's hold into the past, as if it was started 20 minutes ago.
CREATE FUNCTION pg_temp.lapse(p_attempt uuid) RETURNS void
LANGUAGE sql AS $$
  UPDATE checkout_attempts
  SET created_at = now() - interval '20 minutes', due_at = now() - interval '10 minutes'
  WHERE id = p_attempt;
$$;

-- A payer with a dependent: returns the payer's user id; the payer's own
-- player and the dependent are test.player_of(payer) and the dependent query.
CREATE FUNCTION pg_temp.family(p_email text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_dep  uuid;
BEGIN
  PERFORM test.account(p_email, split_part(p_email, '@', 1), 'PM', v_user);
  v_dep := test.dependent('Kid', split_part(p_email, '@', 1), (current_date - interval '10 years')::date);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis)
  VALUES (v_user, v_dep, 'parent', 'minor');
  RETURN v_user;
END $$;

CREATE FUNCTION pg_temp.dependent_of(p_user uuid) RETURNS uuid
LANGUAGE sql AS $$
  SELECT dependent_player_id FROM guardianships WHERE guardian_user_id = p_user LIMIT 1;
$$;

CREATE FUNCTION pg_temp.org_with_docs(p_name text, p_docs integer, p_deleted_days integer) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := test.organization(p_name);
BEGIN
  INSERT INTO organization_documents (organization_id, storage_path, original_filename)
  SELECT v_org, format('users/%s/org-kyb/%s.pdf', gen_random_uuid(), i), 'ssm.pdf'
  FROM generate_series(1, p_docs) AS i;
  IF p_deleted_days IS NOT NULL THEN
    UPDATE organizations SET deleted_at = now() - make_interval(days => p_deleted_days) WHERE id = v_org;
  END IF;
  RETURN v_org;
END $$;

-- An organization with a document and an application reviewed (or only
-- submitted) p_days ago.
CREATE FUNCTION pg_temp.applied(p_name text, p_status approval_status, p_days integer) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid := test.organization(p_name, p_status = 'approved');
BEGIN
  INSERT INTO organization_documents (organization_id, storage_path, original_filename)
  VALUES (v_org, format('users/%s/org-kyb/1.pdf', gen_random_uuid()), 'ssm.pdf');
  INSERT INTO organization_applications
    (organization_id, registered_name, entity_type, status, submitted_at, reviewed_at, review_note)
  VALUES (v_org, p_name, 'independent', p_status, now() - make_interval(days => p_days + 5),
          CASE WHEN p_status <> 'pending' THEN now() - make_interval(days => p_days) END,
          CASE WHEN p_status = 'rejected' THEN 'Unreadable scan' END);
  RETURN v_org;
END $$;

CREATE FUNCTION pg_temp.due() RETURNS uuid[]
LANGUAGE sql AS $$
  SELECT coalesce(array_agg(DISTINCT organization_id ORDER BY organization_id), '{}')
  FROM organization_documents_due_for_purge(100, now());
$$;

DO $$
DECLARE
  v_owner uuid := test.account('dr-owner@test.local', 'Dr', 'Owner');
  v_old   uuid := pg_temp.org_with_docs('DR OLD', 2, 500);
  v_due   uuid := pg_temp.org_with_docs('DR DUE', 1, 31);
  v_young uuid := pg_temp.org_with_docs('DR YOUNG', 1, 29);
  v_live  uuid := pg_temp.org_with_docs('DR LIVE', 1, NULL);
  v_empty uuid := pg_temp.org_with_docs('DR EMPTY', 0, 500);
  v_host  uuid := pg_temp.org_with_docs('DR HOST', 1, 380);
  v_recv  uuid := pg_temp.org_with_docs('DR RECIPIENT', 1, 380);
  v_t     uuid;
  v_pay   uuid;
  v_rejected uuid;
  v_recent   uuid;
  v_pending  uuid;
  v_approved uuid;
  v_again    uuid;
  v_both     uuid;
  v_res   jsonb;
BEGIN
  -- ===== D1: 30 days after deletion, never published ========================
  IF pg_temp.due() IS DISTINCT FROM (SELECT array_agg(o ORDER BY o) FROM unnest(ARRAY[v_old, v_due, v_host, v_recv]) o) THEN
    RAISE EXCEPTION 'D1 FAIL: due were %', pg_temp.due();
  END IF;
  IF (SELECT count(*) FROM organization_documents_due_for_purge(100, now()) WHERE organization_id = v_old) <> 2 THEN
    RAISE EXCEPTION 'D1 FAIL: every document of a due organization should be listed';
  END IF;
  RAISE NOTICE 'D1 PASS — an organization that never published loses its documents 30 days after its deletion';

  -- ===== D2: an unsettled payout holds them back ============================
  UPDATE organizations SET deleted_at = NULL WHERE id = v_host;
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_host, 'standard');
  v_t := pg_temp.tournament(v_host, 'DR OPEN', 0);
  UPDATE organizations SET deleted_at = now() - interval '380 days' WHERE id = v_host;
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents)
  VALUES (v_t, v_recv, 5000) RETURNING id INTO v_pay;
  IF v_host = ANY (pg_temp.due()) OR v_recv = ANY (pg_temp.due()) THEN
    RAISE EXCEPTION 'D2 FAIL: a payout not processed should hold back both sides, due were %', pg_temp.due();
  END IF;
  UPDATE payouts SET status = 'failed', failure_reason = 'Bank rejected', processed_at = now() WHERE id = v_pay;
  IF NOT (v_host = ANY (pg_temp.due()) AND v_recv = ANY (pg_temp.due())) THEN
    RAISE EXCEPTION 'D2 FAIL: once processed, both sides should be due';
  END IF;
  RAISE NOTICE 'D2 PASS — a payout not processed yet holds back the documents of both sides';

  -- ===== D3: p_limit ========================================================
  IF (SELECT array_agg(DISTINCT organization_id) FROM organization_documents_due_for_purge(1, now())) IS DISTINCT FROM ARRAY[v_old]
     OR (SELECT count(*) FROM organization_documents_due_for_purge(1, now())) <> 2 THEN
    RAISE EXCEPTION 'D3 FAIL: p_limit 1 should give the oldest deletion and all its documents';
  END IF;
  IF EXISTS (SELECT 1 FROM organization_documents_due_for_purge(0, now())) THEN
    RAISE EXCEPTION 'D3 FAIL: p_limit 0 should list nothing';
  END IF;
  RAISE NOTICE 'D3 PASS — p_limit caps organizations, not documents, oldest first';

  -- ===== D4: hard delete ====================================================
  DELETE FROM organizations WHERE id = v_young;
  IF EXISTS (SELECT 1 FROM organization_documents WHERE organization_id = v_young) THEN
    RAISE EXCEPTION 'D4 FAIL: document rows should go with the organization';
  END IF;
  RAISE NOTICE 'D4 PASS — hard-deleting an organization takes its document rows';

  -- ===== D5: clients ========================================================
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM organization_documents_due_for_purge(20, now());
    RESET ROLE;
    RAISE EXCEPTION 'D5 FAIL: a client called organization_documents_due_for_purge';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RAISE NOTICE 'D5 PASS — clients can''t call the function';

  -- ===== D6: a rejected application =========================================
  v_rejected := pg_temp.applied('DR REJECTED', 'rejected', 31);
  v_recent   := pg_temp.applied('DR REJECTED RECENTLY', 'rejected', 29);
  v_pending  := pg_temp.applied('DR PENDING', 'pending', 90);
  v_approved := pg_temp.applied('DR APPROVED', 'approved', 90);
  v_again    := pg_temp.applied('DR SENT AGAIN', 'rejected', 60);
  v_both     := pg_temp.applied('DR REJECTED AND DELETED', 'rejected', 31);
  UPDATE organizations SET deleted_at = now() WHERE id = v_both;
  INSERT INTO organization_applications (organization_id, registered_name, entity_type)
  VALUES (v_again, 'DR SENT AGAIN', 'independent');
  IF NOT (v_rejected = ANY (pg_temp.due()) AND v_both = ANY (pg_temp.due())) THEN
    RAISE EXCEPTION 'D6 FAIL: documents of an application rejected 31 days ago should be due, due were %', pg_temp.due();
  END IF;
  IF pg_temp.due() && ARRAY[v_recent, v_pending, v_approved, v_again] THEN
    RAISE EXCEPTION 'D6 FAIL: a recent rejection, or a pending, approved or resent application, is due: %', pg_temp.due();
  END IF;
  UPDATE organization_applications SET status = 'rejected', reviewed_at = now(), review_note = 'Still unreadable'
  WHERE organization_id = v_again AND status = 'pending';
  IF v_again = ANY (pg_temp.due()) THEN
    RAISE EXCEPTION 'D6 FAIL: a second rejection should start its own 30 days';
  END IF;
  RAISE NOTICE 'D6 PASS — a rejected application''s documents are due after 30 days, unless it is sent again';

  -- ===== D7: one that published: 6 months ==================================
  -- 4 days, not 1: 6 months after 30 August is already 28 or 29 February.
  UPDATE organizations SET deleted_at = now() - interval '6 months' + interval '4 days' WHERE id = v_host;
  IF v_host = ANY (pg_temp.due()) THEN
    RAISE EXCEPTION 'D7 FAIL: an organization that published is due before 6 months';
  END IF;
  UPDATE organizations SET deleted_at = now() - interval '6 months' - interval '1 day' WHERE id = v_host;
  IF NOT v_host = ANY (pg_temp.due()) THEN
    RAISE EXCEPTION 'D7 FAIL: an organization that published should be due after 6 months';
  END IF;
  RAISE NOTICE 'D7 PASS — an organization that published keeps its documents 6 months';

  -- ===== D8: an open chargeback holds them back =============================
  v_res := pg_temp.checkout(v_owner, v_t, test.player_of(v_owner));
  INSERT INTO chargebacks (gateway_chargeback_id, gateway_transaction_id, tournament_id, checkout_attempt_id, amount_cents)
  VALUES ('dr-cb', 'dr-purchase', v_t, (v_res ->> 'checkout_attempt_id')::uuid, 100);
  IF v_host = ANY (pg_temp.due()) THEN
    RAISE EXCEPTION 'D8 FAIL: documents are due while a chargeback is open';
  END IF;
  UPDATE chargebacks SET status = 'lost', resolved_at = now() WHERE gateway_chargeback_id = 'dr-cb';
  IF NOT v_host = ANY (pg_temp.due()) THEN
    RAISE EXCEPTION 'D8 FAIL: a resolved chargeback should no longer hold the documents';
  END IF;
  RAISE NOTICE 'D8 PASS — an open chargeback holds the documents until it is resolved';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
