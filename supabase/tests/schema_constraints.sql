-- =============================================================================
-- Regression test: schema constraints match what the app assumes (#953).
--
-- Covers:
--   C1  every new CHECK refuses the state it rules out, by constraint name
--   C2  organizations: an E.164 phone, an entity type, and a registration
--       number exactly when the entity isn't an individual
--   C3  the code columns are enums, and start_checkout refuses an unknown fee
--       tier as INVALID_CART instead of storing it
--   C4  organizations behind a tournament or a payment can't be hard-deleted;
--       deleting a user who granted consent for someone else nulls granted_by
--   C5  the exceptions hold: an automatic payout is approved with no review,
--       and a withdrawn award is rejected with no reviewer or reason
--   C6  a draft saves with no dates, venue or capacity and can't publish that
--       way; the deadline and publish time are checked at the venue's midnight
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
  v_pay    uuid;
  v_payout uuid;
  v_award  uuid;
  v_org2   uuid;
  v_res    jsonb;
BEGIN
  v_user := test.account('sc-owner@test.local', 'O', 'T');
  v_player := test.account('sc-player@test.local', 'P', 'T');
  INSERT INTO organizations (name, entity_type, registration_number, phone, approval_status, reviewed_at,
                             agreement_version, agreement_accepted_at)
    VALUES ('SC ORG', 'company', '202401000001', '+60123456789', 'approved', now(),
            current_organizer_agreement_version(), now())
    RETURNING id INTO v_org;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, entry_fees, max_participants,
    status, slug, published_at, registration_closed_at
  ) VALUES (
    v_org, 'SC T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, '{"standard": {"amount_cents": 4000}}', 100,
    'published', 'sc-t', now(), now() + interval '20 days'
  ) RETURNING id INTO v_t;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city,
    start_date, end_date, registration_deadline,
    time_control_category, rounds, format, base_minutes, increment_seconds, entry_fees, max_participants
  ) VALUES (
    v_org, 'SC DRAFT', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    'classical', 9, 'swiss', 90, 30, '{"standard": {"amount_cents": 4000}}', 100
  ) RETURNING id INTO v_draft;

  -- ===== C1 ===============================================================
  PERFORM pg_temp.expect_check('C1 org review', 'chk_organization_reviewed_at',
    format('UPDATE organizations SET reviewed_at = NULL WHERE id = %L', v_org));
  PERFORM pg_temp.expect_check('C1 org rejection', 'chk_organization_rejection_reason',
    format('UPDATE organizations SET approval_status = ''rejected'' WHERE id = %L', v_org));
  PERFORM pg_temp.expect_check('C1 draft slug', 'chk_tournament_draft_slug',
    format('UPDATE tournaments SET slug = ''sc-draft'' WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C1 published slug', 'chk_tournament_draft_slug',
    format('UPDATE tournaments SET slug = NULL WHERE id = %L', v_t));
  PERFORM pg_temp.expect_check('C1 published close', 'chk_tournament_draft_registration_closed_at',
    format('UPDATE tournaments SET registration_closed_at = NULL WHERE id = %L', v_t));
  PERFORM pg_temp.expect_check('C1 capacity', 'chk_tournament_max_participants',
    format('UPDATE tournaments SET max_participants = 0 WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C1 OKU rejection without a note', 'chk_oku_verifications_review_note',
    format('INSERT INTO oku_verifications (player_id, status, document_path, reviewed_at) VALUES (%L, ''rejected'', ''players/%s/oku/a.pdf'', now())', test.pid(v_player), test.pid(v_player)));
  PERFORM pg_temp.expect_check('C1 OKU review', 'chk_oku_verifications_reviewed_at',
    format('INSERT INTO oku_verifications (player_id, status, document_path) VALUES (%L, ''approved'', ''players/%s/oku/a.pdf'')', test.pid(v_player), test.pid(v_player)));

  v_res := test.create_registration_with_payment(test.pid(v_player), v_t, 'standard', 4000);
  v_reg := (v_res ->> 'registration_id')::uuid;
  v_pay := (v_res ->> 'payment_id')::uuid;
  PERFORM pg_temp.expect_check('C1 paid without paid_at', 'chk_payment_paid_at',
    format('UPDATE payments SET status = ''paid'' WHERE id = %L', v_pay));
  PERFORM pg_temp.expect_check('C1 net', 'chk_payment_net_amount',
    format('UPDATE payments SET net_amount_cents = net_amount_cents + 1 WHERE id = %L', v_pay));
  PERFORM pg_temp.expect_check('C1 currency', 'chk_payment_currency',
    format('UPDATE payments SET currency = ''myr'' WHERE id = %L', v_pay));
  PERFORM pg_temp.expect_check('C1 attempt paid', 'chk_checkout_attempt_paid_at',
    format('UPDATE checkout_attempts SET status = ''paid'' WHERE id = (SELECT checkout_attempt_id FROM payments WHERE id = %L)', v_pay));
  PERFORM pg_temp.expect_check('C1 refund amount', 'chk_refund_amount_positive',
    format('INSERT INTO refunds (registration_id, refund_amount_cents, reason) VALUES (%L, 0, ''tournament_cancelled'')', v_reg));
  PERFORM pg_temp.expect_check('C1 funder email', 'chk_prize_funding_email',
    format('INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents) VALUES (%L, ''Acme'', ''not-an-email'', 100)', v_t));
  RAISE NOTICE 'C1 PASS — the two-way and value CHECKs refuse what they rule out';

  -- ===== C2 ===============================================================
  PERFORM pg_temp.expect_check('C2 phone', 'chk_organization_phone_e164',
    format('UPDATE organizations SET phone = ''+6012-3456789'' WHERE id = %L', v_org));
  PERFORM pg_temp.expect_check('C2 phone no plus', 'chk_organization_phone_e164',
    format('UPDATE organizations SET phone = ''0123456789'' WHERE id = %L', v_org));
  UPDATE organizations SET phone = '+14155550123' WHERE id = v_org;
  PERFORM pg_temp.expect_check('C2 entity', 'NOT NULL',
    format('UPDATE organizations SET entity_type = NULL WHERE id = %L', v_org));
  PERFORM pg_temp.expect_check('C2 company without number', 'chk_organization_registration_number',
    format('UPDATE organizations SET registration_number = NULL WHERE id = %L', v_org));
  PERFORM pg_temp.expect_check('C2 individual with number', 'chk_organization_registration_number',
    format('UPDATE organizations SET entity_type = ''individual'' WHERE id = %L', v_org));
  RAISE NOTICE 'C2 PASS — phone is E.164 (any country), entity type and registration number agree';

  -- ===== C3 ===============================================================
  IF (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'registrations'::regclass AND attname = 'fee_tier') <> 'registration_fee_tier'
     OR (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'payments'::regclass AND attname = 'fee_tier') <> 'registration_fee_tier'
     OR (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'registrations'::regclass AND attname = 'cancellation_reason') <> 'registration_cancellation_reason'
     OR (SELECT atttypid::regtype::text FROM pg_attribute WHERE attrelid = 'refunds'::regclass AND attname = 'reason') <> 'refund_reason'
     OR (SELECT time_control_category(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'payments'::regclass AND attname = 'currency') <> 'character(3)' THEN
    RAISE EXCEPTION 'C3 FAIL: a code column has the wrong type';
  END IF;
  BEGIN
    PERFORM test.create_registration_with_payment(test.pid(v_user), v_t, 'junior', 4000);
    RAISE EXCEPTION 'C3 FAIL: an unknown fee tier was stored';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'INVALID_CART: junior is not a fee tier%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'C3 PASS — fee tiers, cancellation and refund reasons are enums';

  -- ===== C4 ===============================================================
  PERFORM pg_temp.expect_check('C4 organizer', 'tournaments_organization_id_fkey',
    format('DELETE FROM organizations WHERE id = %L', v_org));
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'payments_organization_id_fkey') <> 'r'
     OR (SELECT confdeltype FROM pg_constraint WHERE conname = 'tournaments_organization_id_fkey') <> 'r' THEN
    RAISE EXCEPTION 'C4 FAIL: a foreign key is not ON DELETE RESTRICT';
  END IF;
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'sensitive_data_consents_granted_by_fkey') <> 'n' THEN
    RAISE EXCEPTION 'C4 FAIL: sensitive_data_consents.granted_by is not ON DELETE SET NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid IN ('tournaments'::regclass, 'payments'::regclass)
              AND attname = 'organization_id' AND NOT attnotnull) THEN
    RAISE EXCEPTION 'C4 FAIL: organization_id is nullable';
  END IF;
  RAISE NOTICE 'C4 PASS — the organizing organization is kept; a consent grantor is nulled';

  -- ===== C5 ===============================================================
  INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, amount_cents, approval)
    VALUES (v_t, v_org, v_org, 'automatic', 1000, 'approved') RETURNING id INTO v_payout;
  PERFORM pg_temp.expect_check('C5 early approved unreviewed', 'chk_payout_review_shape',
    format('INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, request_seq, amount_cents, reason, approval) VALUES (%L, %L, %L, ''early'', 1, 1000, ''r'', ''approved'')', v_t, v_org, v_org));
  PERFORM pg_temp.expect_check('C5 failed without reason', 'chk_payout_failure_reason',
    format('UPDATE payouts SET status = ''failed'', processed_at = now() WHERE id = %L', v_payout));
  PERFORM pg_temp.expect_check('C5 processed while pending', 'chk_payout_processed_at',
    format('UPDATE payouts SET processed_at = now() WHERE id = %L', v_payout));
  INSERT INTO prize_awards (tournament_id, organization_id, player_id, category, place, amount_cents)
    VALUES (v_t, v_org, test.pid(v_player), 'open', '1', 1000)
    RETURNING id INTO v_award;
  UPDATE prize_awards SET approval = 'rejected', withdrawn_at = now() WHERE id = v_award;
  PERFORM pg_temp.expect_check('C5 rejected without reason', 'chk_prize_award_rejection_reason',
    format('UPDATE prize_awards SET withdrawn_at = NULL, reviewed_at = now() WHERE id = %L', v_award));
  RAISE NOTICE 'C5 PASS — an automatic payout needs no review; a withdrawn award needs no reviewer';

  -- ===== C6 ===============================================================
  INSERT INTO tournaments (organization_id, name, entry_fees)
    VALUES (v_org, 'SC BARE DRAFT', '{"standard": {"amount_cents": 0}}')
    RETURNING id INTO v_draft;
  IF (SELECT start_date IS NOT NULL OR registration_deadline IS NOT NULL OR venue_name IS NOT NULL
             OR max_participants IS NOT NULL OR commission_rate IS NOT NULL
        FROM tournaments WHERE id = v_draft) THEN
    RAISE EXCEPTION 'C6 FAIL: a bare draft was given stand-in values';
  END IF;
  PERFORM pg_temp.expect_check('C6 blank venue', 'chk_tournament_venue_not_blank',
    format('UPDATE tournaments SET venue_name = ''  '' WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C6 publish without dates', 'chk_tournament_dates_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = now() WHERE id = %L', v_draft));
  UPDATE tournaments
    SET start_date = current_date + 30, end_date = current_date + 30,
        registration_deadline = now() + interval '20 days'
    WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 publish without a format', 'chk_tournament_format_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = registration_deadline WHERE id = %L', v_draft));
  UPDATE tournaments SET time_control_category = 'classical', rounds = 7, format = 'swiss', base_minutes = 60 WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 publish without capacity', 'chk_tournament_max_participants_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = registration_deadline WHERE id = %L', v_draft));
  UPDATE tournaments SET max_participants = 50 WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 publish without a venue', 'chk_tournament_venue_set',
    format('UPDATE tournaments SET status = ''published'', slug = ''sc-bare'', published_at = now(), registration_closed_at = registration_deadline WHERE id = %L', v_draft));

  -- Kuala Lumpur is UTC+8: the first day starts at 16:00 UTC the day before.
  -- A deadline at 01:00 local on the start date passed the old UTC check.
  UPDATE tournaments SET timezone = 'Asia/Kuala_Lumpur' WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 deadline after the venue''s midnight', 'chk_registration_deadline',
    format('UPDATE tournaments SET registration_deadline = (start_date::timestamp + interval ''1 hour'') AT TIME ZONE ''Asia/Kuala_Lumpur'' WHERE id = %L', v_draft));
  UPDATE tournaments
    SET registration_deadline = (start_date::timestamp - interval '1 minute') AT TIME ZONE 'Asia/Kuala_Lumpur'
    WHERE id = v_draft;
  PERFORM pg_temp.expect_check('C6 published after the venue''s midnight', 'chk_published_at',
    format('UPDATE tournaments SET published_at = (start_date::timestamp + interval ''1 hour'') AT TIME ZONE ''Asia/Kuala_Lumpur'' WHERE id = %L', v_t));
  RAISE NOTICE 'C6 PASS — a draft keeps unset fields NULL, can''t publish without them, and dates are checked at the venue';

  -- ===== C7 ===============================================================
  PERFORM pg_temp.expect_check('C7 registration confirmed_at', 'chk_registration_confirmed_shape',
    format('UPDATE registrations SET confirmed_at = now() WHERE id = %L', v_reg));
  PERFORM pg_temp.expect_check('C7 registration cancellation reason', 'chk_registration_cancellation_reason',
    format('UPDATE registrations SET cancellation_reason = ''payment_expired'' WHERE id = %L', v_reg));
  PERFORM pg_temp.expect_check('C7 payment fee tier', 'chk_payment_fee_tier',
    format('UPDATE payments SET fee_tier = NULL WHERE id = %L', v_pay));
  PERFORM pg_temp.expect_check('C7 refund without registration', 'chk_payment_registration_link',
    format('INSERT INTO payments (type, tournament_id, organization_id, gross_amount_cents, platform_fee_cents, net_amount_cents) VALUES (''refund'', %L, %L, 100, 0, 100)', v_t, v_org));

  PERFORM pg_temp.expect_check('C7 payout superseded while pending', 'chk_payout_superseded_failed',
    format('UPDATE payouts SET superseded_by = id WHERE id = %L', v_payout));
  PERFORM pg_temp.expect_check('C7 automatic payout with a reason', 'chk_payout_reason',
    format('UPDATE payouts SET reason = ''r'' WHERE id = %L', v_payout));
  PERFORM pg_temp.expect_check('C7 payout settled while pending', 'chk_payout_settled_amount',
    format('UPDATE payouts SET settled_amount_cents = 1000 WHERE id = %L', v_payout));
  PERFORM pg_temp.expect_check('C7 payout reviewer without time', 'chk_payout_reviewed_by',
    format('UPDATE payouts SET reviewed_by = %L WHERE id = %L', v_user, v_payout));
  PERFORM pg_temp.expect_check('C7 award settled while unpaid', 'chk_prize_award_settled_amount',
    format('UPDATE prize_awards SET settled_amount_cents = 1000 WHERE id = %L', v_award));
  PERFORM pg_temp.expect_check('C7 award payee without reason', 'chk_prize_award_payee_reason',
    format('UPDATE prize_awards SET payee_player_id = %L WHERE id = %L', v_player, v_award));
  PERFORM pg_temp.expect_check('C7 award reviewer without time', 'chk_prize_award_reviewed_by',
    format('UPDATE prize_awards SET reviewed_by = %L WHERE id = %L', v_user, v_award));

  PERFORM pg_temp.expect_check('C7 bug report filed with an error', 'chk_bug_report_filing_error',
    'INSERT INTO bug_reports (description, github_issue_number, filed_at, filing_error) VALUES (''x'', 1, now(), ''e'')');
  PERFORM pg_temp.expect_check('C7 invitation expiring at send', 'chk_invitation_expires_after_sent',
    format('INSERT INTO organization_invitations (organization_id, email, role_id, token_hash, expires_at) VALUES (%L, ''sc-x@test.local'', (SELECT id FROM roles WHERE scope = ''organization'' LIMIT 1), repeat(''e'', 64), now())', v_org));
  PERFORM pg_temp.expect_check('C7 blank cancellation reason', 'chk_cancellation_reason',
    format('INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason) VALUES (%L, %L, ''  '')', v_t, v_user));
  PERFORM pg_temp.expect_check('C7 blank funder name', 'chk_prize_funding_funder_name',
    format('INSERT INTO prize_fundings (tournament_id, funder_name, funder_email, amount_cents) VALUES (%L, ''  '', ''a@test.local'', 100)', v_t));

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
  PERFORM pg_temp.expect_check('C7 national country without id', 'chk_players_national_rating_shape',
    format('UPDATE players SET national_rating_country = ''MY'' WHERE user_id = %L', v_player));

  INSERT INTO organizations (name, entity_type) VALUES ('SC PENDING ORG', 'individual') RETURNING id INTO v_org2;
  PERFORM pg_temp.expect_check('C7 org reviewer without time', 'chk_organization_reviewed_by',
    format('UPDATE organizations SET reviewed_by = %L WHERE id = %L', v_user, v_org2));
  PERFORM pg_temp.expect_check('C7 agreement acceptor without time', 'chk_organization_agreement_accepted_by',
    format('UPDATE organizations SET agreement_accepted_by = %L WHERE id = %L', v_user, v_org2));
  PERFORM pg_temp.expect_check('C7 links object', 'chk_organization_links_array',
    format('UPDATE organizations SET links = ''{}'' WHERE id = %L', v_org2));

  PERFORM pg_temp.expect_check('C7 publisher on a draft', 'chk_tournament_published_by',
    format('UPDATE tournaments SET published_by = %L WHERE id = %L', v_user, v_draft));
  PERFORM pg_temp.expect_check('C7 age without a cutoff date', 'chk_tournaments_age_cutoff_set',
    format('UPDATE tournaments SET max_age = 12 WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C7 entry fees array', 'chk_tournament_entry_fees_object',
    format('UPDATE tournaments SET entry_fees = ''[]'' WHERE id = %L', v_draft));
  PERFORM pg_temp.expect_check('C7 prizes array', 'chk_tournament_prizes_object',
    format('UPDATE tournaments SET prizes = ''[]'' WHERE id = %L', v_draft));
  RAISE NOTICE 'C7 PASS — the remaining shape, reviewer, value and jsonb-type CHECKs refuse what they rule out';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
