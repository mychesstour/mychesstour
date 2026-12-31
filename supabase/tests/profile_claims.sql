-- =============================================================================
-- Regression test: claiming an old profile (#1038): request_profile_claim,
-- approve_profile_claim and reject_profile_claim.
--
-- Covers:
--   R1  a matching name and document makes one pending request, whatever the
--       case and spacing of the name; the same request again changes nothing
--   R2  another name, another document, a player with an account, one with an
--       active guardian and one under 18 make none, and raise nothing
--   R3  a closed account can't claim
--   A1  approving links the account to the old record, keeps its id, details
--       and entries, and moves the newer record's entry, prize, Terms, card,
--       consent, helper and gaps in the details onto it, and its national rating ids
--       for the countries the old record has none for
--   A2  an approval is refused without the permission, when already reviewed,
--       when somebody acts for the player again, when both hold an entry in one
--       tournament, and when a file changed
--   J1  rejecting needs a reason and the permission, once
--
-- Runs inside a transaction that ROLLBACKs. A failing assertion RAISEs; on
-- success it prints "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.refused(p_sql text, p_code text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RAISE EXCEPTION 'FAIL: % was not refused with %', p_sql, p_code;
EXCEPTION WHEN raise_exception OR insufficient_privilege OR no_data_found THEN
  IF SQLERRM NOT LIKE p_code || ':%' THEN RAISE; END IF;
END;
$$;

DO $$
DECLARE
  v_first    uuid;
  v_admin    uuid := test.admin();
  v_user     uuid := test.account('claim.ada@test.local', 'Ada', 'Tan Wei', gen_random_uuid(), DATE '1990-01-01');
  v_guardian uuid := test.account('claim.guard@test.local', 'Gina', 'Guard', gen_random_uuid(), DATE '1970-01-01');
  v_owner    uuid := test.account('claim.owner@test.local', 'Olu', 'Owner', gen_random_uuid(), DATE '1970-01-01');
  v_old      uuid := test.dependent('Ada', 'Tan  wei', DATE '1990-01-01');
  v_new      uuid := test.pid(v_user);
  v_minor    uuid := test.dependent('Mia', 'Minor', (current_date - interval '10 years')::date);
  v_org      uuid;
  v_t        uuid;
  v_t2       uuid;
  v_r_old    uuid;
  v_r_new    uuid;
  v_req      uuid;
  v_hash     text;
  v_count    integer;
  v_gone     uuid;
  v_row      record;
  v_oku      text;
BEGIN
  UPDATE player_details SET contact_email = 'old@test.local' WHERE player_id = v_old;
  UPDATE players SET gender = NULL WHERE id = v_old;
  SELECT id_hash INTO v_hash FROM player_details WHERE player_id = v_old;

  -- ===== R1 ===============================================================
  v_first := request_profile_claim(v_user, ' ADA ', 'tan wei', 'passport', v_hash);
  IF v_first IS NULL OR request_profile_claim(v_user, 'Ada', 'TanWei', 'passport', v_hash) IS NOT NULL THEN
    RAISE EXCEPTION 'R1 FAIL: only the first of two requests should be reported as new';
  END IF;
  IF (SELECT profile_claim_requested_at FROM users WHERE id = v_user) IS NULL THEN
    RAISE EXCEPTION 'R1 FAIL: the player isn''t shown that they asked';
  END IF;
  UPDATE users SET profile_claim_requested_at = NULL WHERE id = v_user;
  SELECT count(*) INTO v_count FROM profile_claim_requests
   WHERE player_id = v_old AND user_id = v_user AND status = 'pending';
  IF v_count <> 1 THEN RAISE EXCEPTION 'R1 FAIL: % pending requests, expected 1', v_count; END IF;
  SELECT id INTO v_req FROM profile_claim_requests WHERE player_id = v_old;
  RAISE NOTICE 'R1 PASS: a match makes one pending request';

  -- ===== R2 ===============================================================
  PERFORM request_profile_claim(v_guardian, 'Ada', 'Tan Wei', 'passport', v_hash);
  PERFORM request_profile_claim(v_user, 'Eve', 'Tan Wei', 'passport', v_hash);
  PERFORM request_profile_claim(v_user, 'Ada', 'Tan Wei', 'nric', v_hash);
  PERFORM request_profile_claim(v_user, 'Ada', 'Tan Wei', 'passport', test.id_hash('nobody'));
  PERFORM request_profile_claim(v_user, 'Mia', 'Minor', 'passport',
    (SELECT id_hash::text FROM player_details WHERE player_id = v_minor));
  UPDATE player_details SET id_type = 'passport', id_hash = test.id_hash('own'), id_last4 = '0001'
   WHERE player_id = test.pid(v_owner);
  PERFORM request_profile_claim(v_user, 'Olu', 'Owner', 'passport', test.id_hash('own'));
  v_gone := (test.create_dependent(v_guardian, 'Dee', 'Dependent', DATE '1992-02-02', 'other',
    'authorised', '2026-01-01')->>'dependent_id')::uuid;
  PERFORM request_profile_claim(v_user, 'Dee', 'Dependent', 'passport',
    (SELECT id_hash::text FROM player_details WHERE player_id = v_gone));
  SELECT count(*) INTO v_count FROM profile_claim_requests;
  IF v_count <> 1 THEN RAISE EXCEPTION 'R2 FAIL: % requests, expected only the first', v_count; END IF;
  IF request_profile_claim(v_user, 'No', 'Body', 'passport', test.id_hash('nobody')) IS NOT NULL
     OR (SELECT profile_claim_requested_at FROM users WHERE id = v_user) IS NULL THEN
    RAISE EXCEPTION 'R2 FAIL: a request that matches nothing looks different to the player';
  END IF;
  RAISE NOTICE 'R2 PASS: no match makes no request and says nothing';

  -- ===== R3 ===============================================================
  PERFORM pg_temp.refused(format(
    'SELECT request_profile_claim(%L, ''Ada'', ''Tan Wei'', ''passport'', %L)', gen_random_uuid(), v_hash),
    'CLAIM_NOT_ALLOWED');
  RAISE NOTICE 'R3 PASS: only a live account can claim';

  -- ---- both records played, and the newer one has everything else ---------
  v_org := test.organization('Claims Org', true, v_owner);
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_city, start_date, end_date,
    registration_deadline, time_control_category, rounds, format, base_minutes,
    increment_seconds, max_participants, status
  )
  SELECT v_org, n, 'Venue', 'Penang', 'George Town',
         current_date + 30, current_date + 30, now() + interval '20 days', 'rapid', 7, 'swiss', 15, 0, 50, 'draft'
  FROM unnest(ARRAY['Claims Old Open', 'Claims New Open']) AS n;
  SELECT id INTO v_t FROM tournaments WHERE name = 'Claims Old Open';
  SELECT id INTO v_t2 FROM tournaments WHERE name = 'Claims New Open';
  INSERT INTO tournament_entry_fees (tournament_id, id, tier, amount_cents)
  VALUES (v_t, 1, 'standard', 5000), (v_t2, 1, 'standard', 5000);
  INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status, confirmed_at)
  VALUES (v_old, v_t, 1, 'confirmed', now()) RETURNING id INTO v_r_old;
  INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status, confirmed_at)
  VALUES (v_new, v_t2, 1, 'confirmed', now()) RETURNING id INTO v_r_new;
  WITH c AS (
    INSERT INTO tournament_prize_categories (tournament_id, name, sort_order)
    VALUES (v_t2, 'Open', 0) RETURNING id
  )
  INSERT INTO tournament_prizes (tournament_id, category_id, placement, cash_cents, winner, winner_entered_at)
  SELECT v_t2, id, 1, 10000, v_new, now() FROM c;
  UPDATE players SET gender = 'female', nationality = 'SG',
         avatar_path = 'players/' || v_new || '/me.png'
   WHERE id = v_new;
  INSERT INTO terms_acceptances (version, accepted_by, on_behalf) VALUES ('2026-01-01', v_user, v_new);
  PERFORM record_sensitive_data_consent(v_new, 'health', true, '2026-12-01');
  INSERT INTO sensitive_data_consents (player_id, category, version, granted_by, on_behalf_basis)
  VALUES (v_old, 'health', '2026-01-01', v_guardian, 'authorised');
  v_oku := 'players/' || v_new || '/oku/card.pdf';
  INSERT INTO oku_verifications (player_id, document_path, submitted_by) VALUES (v_new, v_oku, v_user);
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method)
  VALUES (v_guardian, v_new, 'other', 'authorised', 'player_invite');
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method, status, revoked_at)
  VALUES (v_guardian, v_old, 'other', 'authorised', 'guardian_attestation', 'revoked', now()),
         (v_user, v_old, 'other', 'authorised', 'guardian_attestation', 'revoked', now());

  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  VALUES (v_old, 'MY', 1, false), (v_new, 'MY', 2, false), (v_new, 'SG', 77, true);

  -- ===== A2 ===============================================================
  PERFORM pg_temp.refused(format('SELECT approve_profile_claim(%L, %L, %L, %L)', v_req, v_guardian, v_oku,
    'players/' || v_new || '/me.png'), 'FORBIDDEN');
  PERFORM pg_temp.refused(format('SELECT approve_profile_claim(%L, %L)', v_req, v_admin), 'CLAIM_FILES_CHANGED');
  PERFORM pg_temp.refused(format('SELECT approve_profile_claim(%L, %L)', gen_random_uuid(), v_admin), 'CLAIM_NOT_FOUND');

  UPDATE guardianships SET status = 'active', revoked_at = NULL
   WHERE dependent_player_id = v_old AND guardian_user_id = v_guardian;
  PERFORM pg_temp.refused(format('SELECT approve_profile_claim(%L, %L)', v_req, v_admin), 'CLAIM_NOT_ALLOWED');
  UPDATE guardianships SET status = 'revoked', revoked_at = now()
   WHERE dependent_player_id = v_old AND guardian_user_id = v_guardian;

  UPDATE registrations SET tournament_id = v_t WHERE id = v_r_new;
  PERFORM pg_temp.refused(format('SELECT approve_profile_claim(%L, %L)', v_req, v_admin), 'CLAIM_SAME_TOURNAMENT');
  UPDATE registrations SET tournament_id = v_t2 WHERE id = v_r_new;
  RAISE NOTICE 'A2 PASS: the refusals';

  -- ===== A1 ===============================================================
  v_gone := approve_profile_claim(v_req, v_admin, v_oku, 'players/' || v_new || '/me.png');
  IF v_gone <> v_new OR EXISTS (SELECT 1 FROM players WHERE id = v_new) THEN
    RAISE EXCEPTION 'A1 FAIL: the newer record is still there';
  END IF;

  SELECT * INTO v_row FROM players p JOIN player_details d ON d.player_id = p.id WHERE p.user_id = v_user;
  IF v_row.id IS DISTINCT FROM v_old OR v_row.gender IS DISTINCT FROM 'female'
     OR v_row.nationality <> 'MY' OR v_row.id_hash <> v_hash OR v_row.contact_email IS NOT NULL
     OR v_row.avatar_path <> 'players/' || v_old || '/me.png' THEN
    RAISE EXCEPTION 'A1 FAIL: the old record holds %', v_row;
  END IF;

  SELECT string_agg(country || national_rating_id || verified, ',' ORDER BY country) INTO v_hash
  FROM player_national_rating_ids WHERE player_id = v_old;
  IF v_hash IS DISTINCT FROM 'MY1false,SG77true' THEN
    RAISE EXCEPTION 'A1 FAIL: the old record''s national rating ids are %', v_hash;
  END IF;

  SELECT count(*) INTO v_count FROM registrations WHERE id IN (v_r_old, v_r_new) AND player_id = v_old;
  IF v_count <> 2 THEN RAISE EXCEPTION 'A1 FAIL: % of 2 entries on the old record', v_count; END IF;
  IF NOT EXISTS (SELECT 1 FROM tournament_prizes WHERE tournament_id = v_t2 AND winner = v_old) THEN
    RAISE EXCEPTION 'A1 FAIL: the prize is gone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM terms_acceptances WHERE on_behalf = v_old AND accepted_by = v_user) THEN
    RAISE EXCEPTION 'A1 FAIL: the accepted Terms are gone';
  END IF;
  SELECT count(*) INTO v_count FROM sensitive_data_consents
   WHERE player_id = v_old AND withdrawn_at IS NULL AND granted_by = v_user;
  IF v_count <> 1 OR EXISTS (SELECT 1 FROM sensitive_data_consents
       WHERE player_id = v_old AND withdrawn_at IS NULL AND granted_by = v_guardian) THEN
    RAISE EXCEPTION 'A1 FAIL: the player''s own consent doesn''t stand alone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM oku_verifications
                  WHERE player_id = v_old AND document_path = 'players/' || v_old || '/oku/card.pdf') THEN
    RAISE EXCEPTION 'A1 FAIL: the OKU card is gone';
  END IF;
  SELECT count(*) INTO v_count FROM guardianships WHERE dependent_player_id = v_old;
  IF v_count <> 1 OR NOT EXISTS (
    SELECT 1 FROM guardianships WHERE dependent_player_id = v_old AND guardian_user_id = v_guardian
       AND authorisation_method = 'player_invite' AND status = 'active') THEN
    RAISE EXCEPTION 'A1 FAIL: the helper isn''t the only one left on the record';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profile_claim_requests
                  WHERE id = v_req AND status = 'approved' AND reviewed_by = v_admin) THEN
    RAISE EXCEPTION 'A1 FAIL: the request isn''t approved';
  END IF;
  IF (SELECT profile_claim_requested_at FROM users WHERE id = v_user) IS NOT NULL THEN
    RAISE EXCEPTION 'A1 FAIL: the player still sees a request waiting';
  END IF;
  PERFORM pg_temp.refused(format('SELECT approve_profile_claim(%L, %L)', v_req, v_admin), 'CLAIM_REVIEWED');
  RAISE NOTICE 'A1 PASS: the old record has the account and both histories';

  -- ===== J1 ===============================================================
  v_old := test.dependent('Olu', 'Owner', DATE '1970-01-01');
  PERFORM request_profile_claim(v_owner, 'Olu', 'Owner', 'passport',
    (SELECT id_hash::text FROM player_details WHERE player_id = v_old));
  SELECT id INTO STRICT v_req FROM profile_claim_requests WHERE player_id = v_old;
  PERFORM pg_temp.refused(format('SELECT reject_profile_claim(%L, %L, ''  '')', v_req, v_admin), 'REASON_REQUIRED');
  PERFORM pg_temp.refused(format('SELECT reject_profile_claim(%L, %L, ''No'')', v_req, v_guardian), 'FORBIDDEN');
  PERFORM reject_profile_claim(v_req, v_admin, ' Not the same person. ');
  IF (SELECT review_note FROM profile_claim_requests WHERE id = v_req AND status = 'rejected')
     IS DISTINCT FROM 'Not the same person.' THEN
    RAISE EXCEPTION 'J1 FAIL: the rejection wasn''t recorded';
  END IF;
  IF test.pid(v_owner) = v_old THEN RAISE EXCEPTION 'J1 FAIL: a rejection linked the account'; END IF;
  PERFORM pg_temp.refused(format('SELECT reject_profile_claim(%L, %L, ''Again'')', v_req, v_admin), 'CLAIM_REVIEWED');
  IF (SELECT profile_claim_requested_at FROM users WHERE id = v_owner) IS NOT NULL THEN
    RAISE EXCEPTION 'J1 FAIL: the player still sees a request waiting';
  END IF;
  IF request_profile_claim(v_owner, 'Olu', 'Owner', 'passport',
       (SELECT id_hash::text FROM player_details WHERE player_id = v_old)) IS NULL THEN
    RAISE EXCEPTION 'J1 FAIL: the player can''t ask again';
  END IF;
  RAISE NOTICE 'J1 PASS: a rejection needs a reason, once';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END;
$$;

ROLLBACK;
