-- =============================================================================
-- Regression test: schema constraints match what the app assumes (#953).
--
-- Covers:
--   C1  every new CHECK refuses the state it rules out, by constraint name
--   C2  organizations: an E.164 phone (the entity type and registration
--       number moved to organization_applications.sql in #1095)
--   C3  the code columns are enums or fee-row ids, and start_checkout refuses
--       an unknown entry fee as INVALID_CART instead of storing it
--   C4  deleting an organization deletes its tournaments, but one with a
--       registration or a payment line can't go, so neither can the
--       organization (#1101);
--       deleting a user who granted consent for someone else nulls granted_by
--   C5  a payout's failure reason and processed_at follow its status (review
--       moved to early_payout_requests and prize awards went in the revised
--       schema)
--   C6  a draft saves with no dates, venue or capacity, and can't publish
--       without dates or a venue, or under a published tournament's name; the deadline and publish time are read at the venue
--       (#988)
--   C7  the remaining two-way, x_by => x_at, value and jsonb-type CHECKs
--       (#992); ratings are checked in rating_history.sql (#1005)
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.expect_check(p_label text, p_constraint text, p_sql text)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_name text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION
    WHEN check_violation OR not_null_violation OR foreign_key_violation THEN
      GET STACKED DIAGNOSTICS v_name = CONSTRAINT_NAME;
      IF v_name IS DISTINCT FROM p_constraint AND p_constraint <> 'NOT NULL' THEN
        RAISE EXCEPTION '% FAIL: refused by % instead of %', p_label, v_name, p_constraint;
      END IF;
      RETURN;
  END;
  RAISE EXCEPTION '% FAIL: % was accepted', p_label, p_constraint;
END;
$$;

DO $$
DECLARE
  v_org    uuid;
  v_user   uuid;
  v_player uuid;
  v_t      uuid;
  v_draft  uuid;
  v_reg    uuid;
  v_pay    bigint;
  v_payout uuid;
  v_org2   uuid;
  v_res    jsonb;
BEGIN
  v_user := test.account('sc-owner@test.local', 'O', 'T');
  v_player := test.account('sc-player@test.local', 'P', 'T');
  v_org := test.organization('SC ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org, 'standard');
  INSERT INTO organizer_agreement_acceptances (organization_id, version) VALUES (v_org, current_organizer_agreement_version());
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SC T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100,
    'published', 'sc-t', now(), now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, max_participants
  ) VALUES (
    v_org, 'SC DRAFT', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, 100
  ) RETURNING id INTO v_draft;

  -- ===== C1 ===============================================================
  PERFORM pg_temp.expect_check('C1 draft slug', 'chk_tournaments_draft_slug',
    format('UPDATE tournaments SET slug = ''sc-draft'' WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C1 published slug', 'chk_tournaments_draft_slug',
    format('UPDATE tournaments SET slug = NULL WHERE id = %L', v_t));
  PERFORM pg_temp.expect_check('C1 published close', 'chk_tournaments_draft_registration_closed_at',
    format('UPDATE tournaments SET registration_closed_at = NULL WHERE id = %L', v_t));
  PERFORM pg_temp.expect_check('C1 capacity', 'chk_tournaments_max_participants',
    format('UPDATE tournaments SET max_participants = 0 WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C1 OKU rejection without a note', 'chk_oku_verifications_review_note',
    format('INSERT INTO oku_verifications (player_id, status, document_path, reviewed_at) VALUES (%L, ''rejected'', ''players/%s/oku/a.pdf'', now())', test.pid(v_player), test.pid(v_player)));
  PERFORM pg_temp.expect_check('C1 OKU review', 'chk_oku_verifications_reviewed_at',
    format('INSERT INTO oku_verifications (player_id, status, document_path) VALUES (%L, ''approved'', ''players/%s/oku/a.pdf'')', test.pid(v_player), test.pid(v_player)));

  v_res := test.create_registration_with_payment(test.pid(v_player), v_t, 'standard', 4000);
  v_reg := (v_res ->> 'registration_id')::uuid;
  v_pay := (v_res ->> 'payment_id')::bigint;
  PERFORM pg_temp.expect_check('C1 net', 'chk_payments_net_amount',
    format('UPDATE payments SET net_amount_cents = net_amount_cents + 1 WHERE id = %L', v_pay));
  PERFORM pg_temp.expect_check('C1 currency', 'chk_checkout_attempts_currency',
    format('UPDATE checkout_attempts SET currency = ''myr'' WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = %L)', v_pay));
  PERFORM pg_temp.expect_check('C1 attempt paid', 'chk_checkout_attempts_paid_at',
    format('UPDATE checkout_attempts SET status = ''paid'' WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = %L)', v_pay));
  RAISE NOTICE 'C1 PASS — the two-way and value CHECKs refuse what they rule out';

  -- ===== C2 ===============================================================
  PERFORM pg_temp.expect_check('C2 phone', 'chk_organizations_phone_e164',
    format('UPDATE organizations SET phone = ''+6012-3456789'' WHERE id = %L', v_org));
  PERFORM pg_temp.expect_check('C2 phone no plus', 'chk_organizations_phone_e164',
    format('UPDATE organizations SET phone = ''0123456789'' WHERE id = %L', v_org));
  UPDATE organizations SET phone = '+14155550123' WHERE id = v_org;
  RAISE NOTICE 'C2 PASS — phone is E.164 (any country)';

  -- ===== C3 ===============================================================
  IF (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'registrations'::regclass AND attname = 'entry_fee_id') <> 'smallint'
     OR (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'payments'::regclass AND attname = 'entry_fee_id') <> 'smallint'
     OR (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'registrations'::regclass AND attname = 'cancellation_reason') <> 'registration_cancellation_reason'
     OR (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'refunds'::regclass AND attname = 'reason') <> 'refund_reason'
     OR (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'checkout_attempts'::regclass AND attname = 'currency') <> 'character(3)' THEN
    RAISE EXCEPTION 'C3 FAIL: a code column has the wrong type';
  END IF;
  BEGIN
    PERFORM start_checkout(v_user, v_t, jsonb_build_array(jsonb_build_object('player_id', test.pid(v_user), 'entry_fee_id', 99)));
    RAISE EXCEPTION 'C3 FAIL: an unknown entry fee was stored';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'INVALID_CART: 99 is not an entry fee of this tournament%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C3 PASS — lines name a fee row; cancellation and refund reasons are enums';

  -- ===== C4 ===============================================================
  PERFORM pg_temp.expect_check('C4 organizer', 'registrations_tournament_id_fkey',
    format('DELETE FROM organizations WHERE id = %L', v_org));
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'payments_tournament_id_fkey') <> 'r'
     OR (SELECT confdeltype FROM pg_constraint WHERE conname = 'registrations_tournament_id_fkey') <> 'r'
     OR (SELECT confdeltype FROM pg_constraint WHERE conname = 'tournaments_organization_id_fkey') <> 'c' THEN
    RAISE EXCEPTION 'C4 FAIL: tournaments should cascade from the organization and restrict on registrations and payments';
  END IF;
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'sensitive_data_consents_granted_by_fkey') <> 'n' THEN
    RAISE EXCEPTION 'C4 FAIL: sensitive_data_consents.granted_by is not ON DELETE SET NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'tournaments'::regclass
              AND attname = 'organization_id' AND NOT attnotnull) THEN
    RAISE EXCEPTION 'C4 FAIL: organization_id is nullable';
  END IF;
  RAISE NOTICE 'C4 PASS — an organization with a registration is kept; a consent grantor is nulled';

  -- ===== C5 ===============================================================
  INSERT INTO payouts (tournament_id, recipient_org_id, amount_cents)
    VALUES (v_t, v_org, 1000) RETURNING id INTO v_payout;
  PERFORM pg_temp.expect_check('C5 failed without reason', 'chk_payouts_failure_reason',
    format('UPDATE payouts SET status = ''failed'', processed_at = now() WHERE id = %L', v_payout));
  PERFORM pg_temp.expect_check('C5 processed while pending', 'chk_payouts_processed_at',
    format('UPDATE payouts SET processed_at = now() WHERE id = %L', v_payout));
  RAISE NOTICE 'C5 PASS — a payout''s failure and processing stamps agree with its status';

  -- ===== C6 ===============================================================
  INSERT INTO tournaments (organization_id, name)
    VALUES (v_org, 'SC BARE DRAFT')
    RETURNING id INTO v_draft;
  IF (SELECT start_date IS NOT NULL OR registration_deadline IS NOT NULL OR venue_name IS NOT NULL
             OR max_participants IS NOT NULL
             OR (SELECT commission_rate FROM tournament_details WHERE tournament_id = v_draft) IS NOT NULL
        FROM tournaments WHERE id = v_draft) THEN
    RAISE EXCEPTION 'C6 FAIL: a bare draft was given stand-in values';
  END IF;
  PERFORM pg_temp.expect_check('C6 blank venue', 'chk_tournaments_venue_not_blank',
    format('UPDATE tournaments SET venue_name = ''  '' WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C6 publish without dates', 'chk_tournaments_dates_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = now() WHERE id = %L', v_draft));
  UPDATE tournaments
    SET start_date = current_date + 30, end_date = current_date + 30,
        registration_deadline = now() + interval '20 days'
    WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 publish without a format', 'chk_tournaments_format_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = registration_deadline WHERE id = %L', v_draft));
  UPDATE tournaments SET time_control_category = 'classical', rounds = 7, format = 'swiss', base_minutes = 60 WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 publish without a venue', 'chk_tournaments_venue_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = registration_deadline WHERE id = %L', v_draft));

  -- A published name is taken, case ignored.
  -- 'SC T' is the published tournament above, and any draft may share it.
  UPDATE tournaments SET name = 'sc t' WHERE id = v_draft;
  DECLARE
    v_name text;
  BEGIN
    UPDATE tournaments
      SET venue_name = 'Venue', venue_state = 'Selangor', venue_city = 'Address',
          status = 'published', slug = 'sc-bare', published_at = now(), registration_closed_at = registration_deadline
      WHERE id = v_draft;
    RAISE EXCEPTION 'C6 FAIL: published under a name already taken';
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_name = CONSTRAINT_NAME;
    IF v_name <> 'uq_tournaments_name_published' THEN
      RAISE EXCEPTION 'C6 FAIL: refused by % instead of the name index', v_name;
    END IF;
  END;
  UPDATE tournaments SET name = 'SC BARE DRAFT' WHERE id = v_draft;

  -- Kuala Lumpur is UTC+8: the first day ends at 16:00 UTC. The deadline can
  -- be on the first day at the venue, not after it.
  UPDATE tournaments SET timezone = 'Asia/Kuala_Lumpur' WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 deadline after the first day at the venue', 'chk_tournaments_registration_deadline',
    format('UPDATE tournaments SET registration_deadline = (start_date + 1)::timestamp AT TIME ZONE ''Asia/Kuala_Lumpur'' WHERE id = %L', v_draft));
  UPDATE tournaments
    SET registration_deadline = (start_date::timestamp - interval '1 minute') AT TIME ZONE 'Asia/Kuala_Lumpur'
    WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 published after the venue''s midnight', 'chk_tournaments_published_at',
    format('UPDATE tournaments SET published_at = (start_date::timestamp + interval ''1 hour'') AT TIME ZONE ''Asia/Kuala_Lumpur'' WHERE id = %L', v_t));
  RAISE NOTICE 'C6 PASS — a draft keeps unset fields NULL, can''t publish without them, and dates are checked at the venue';

  -- ===== C7 ===============================================================
  PERFORM pg_temp.expect_check('C7 registration confirmed_at', 'chk_registrations_confirmed_shape',
    format('UPDATE registrations SET confirmed_at = now() WHERE id = %L', v_reg));
  PERFORM pg_temp.expect_check('C7 registration cancellation reason', 'chk_registrations_cancellation_reason',
    format('UPDATE registrations SET cancellation_reason = ''payment_expired'' WHERE id = %L', v_reg));

  PERFORM pg_temp.expect_check('C7 payout superseded while pending', 'chk_payouts_superseded_failed',
    format('UPDATE payouts SET superseded_by = id WHERE id = %L', v_payout));

  PERFORM pg_temp.expect_check('C7 bug report filed with an error', 'chk_bug_reports_filing_error',
    'INSERT INTO bug_reports (description, github_issue_number, filed_at, filing_error) VALUES (''x'', 1, now(), ''e'')');
  PERFORM pg_temp.expect_check('C7 invitation expiring at send', 'chk_organization_invitations_expires_after_sent',
    format('INSERT INTO organization_invitations (organization_id, email, role_id, token_hash, expires_at) VALUES (%L, ''sc-x@test.local'', (SELECT id FROM roles WHERE scope = ''organization'' LIMIT 1), repeat(''e'', 64), now())', v_org));
  PERFORM pg_temp.expect_check('C7 blank cancellation reason', 'chk_tournament_cancellation_requests_reason',
    format('INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason) VALUES (%L, %L, ''  '')', v_t, v_user));

  UPDATE users SET email = 'SC-Owner@Test.Local' WHERE id = v_user;
  IF (SELECT email FROM users WHERE id = v_user) <> 'sc-owner@test.local' THEN
    RAISE EXCEPTION 'C7 FAIL: an email was stored with capitals';
  END IF;
  ALTER TABLE users DISABLE TRIGGER lower_email;
  PERFORM pg_temp.expect_check('C7 email with capitals', 'chk_users_email_lower',
    format('UPDATE users SET email = ''SC-Owner@test.local'' WHERE id = %L', v_user));
  ALTER TABLE users ENABLE TRIGGER lower_email;
  PERFORM pg_temp.expect_check('C7 OKU document in another folder', 'chk_oku_verifications_document_path_own_folder',
    format('INSERT INTO oku_verifications (player_id, document_path) SELECT id, ''users/%s/oku/a.pdf'' FROM players WHERE user_id = %L', v_user, v_player));
  PERFORM pg_temp.expect_check('C7 OKU reviewer without time', 'chk_oku_verifications_reviewed_by',
    format('INSERT INTO oku_verifications (player_id, document_path, reviewed_by) SELECT id, ''players/'' || id || ''/oku/a.pdf'', %L FROM players WHERE user_id = %L', v_user, v_player));
  PERFORM pg_temp.expect_check('C7 OKU pending with a note', 'chk_oku_verifications_review_note',
    format('INSERT INTO oku_verifications (player_id, document_path, review_note) SELECT id, ''players/'' || id || ''/oku/a.pdf'', ''early'' FROM players WHERE user_id = %L', v_player));
  PERFORM pg_temp.expect_check('C7 national rating id country in lower case', 'chk_player_national_rating_ids_country_iso',
    format('INSERT INTO player_national_rating_ids (player_id, country, national_rating_id) SELECT id, ''my'', 1 FROM players WHERE user_id = %L', v_player));

  v_org2 := test.organization('SC PENDING ORG');
  INSERT INTO organization_pricing_plans (organization_id, plan) VALUES (v_org2, 'standard');
  PERFORM pg_temp.expect_check('C7 links object', 'chk_organizations_links_array',
    format('UPDATE organizations SET links = ''{}'' WHERE id = %L', v_org2));

  -- A publisher on a draft: tournament_details.sql D7.
  PERFORM pg_temp.expect_check('C7 age without a cutoff date', 'chk_tournaments_age_cutoff_set',
    format('UPDATE tournaments SET max_age = 12 WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C7 paid fee under RM5', 'chk_tournament_entry_fees_amount',
    format('INSERT INTO tournament_entry_fees (id, tournament_id, tier, amount_cents) VALUES (1, %L, ''standard'', 100)', v_draft));
  RAISE NOTICE 'C7 PASS — the remaining shape, reviewer, value and jsonb-type CHECKs refuse what they rule out';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
