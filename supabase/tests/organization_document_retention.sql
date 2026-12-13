-- =============================================================================
-- Retention of business verification documents (#669,
-- 20261211090100_organization_document_retention.sql):
--   * partnership_ended_at follows rejection, resubmission and soft deletion
--   * end_organization_partnership records an approved organization's end
--   * organization_documents_due_for_purge lists only organizations past the
--     cutoff with documents, no hold and no payout in flight, up to p_limit
--   * an organization with documents can no longer be hard-deleted
--   * clients can neither read the holds nor call the functions
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. It runs inside a transaction that ROLLBACKs at the
-- end and persists NOTHING. A failing assertion RAISEs; on success it prints
-- "ALL SCENARIOS PASSED" via NOTICE.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.make_org(p_name text, p_status approval_status, p_docs integer)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_org uuid;
BEGIN
  INSERT INTO organizations (name, email, entity_type, approval_status, registration_number,
                             reviewed_at, rejection_reason)
    VALUES (p_name, lower(replace(p_name, ' ', '-')) || '@test.local', 'company', p_status, 'TEST-REG-1',
            CASE WHEN p_status <> 'pending' THEN now() END,
            CASE WHEN p_status = 'rejected' THEN 'Test rejection' END)
    RETURNING id INTO v_org;
  INSERT INTO organization_documents (organization_id, doc_type, storage_path, original_filename)
    SELECT v_org, 'ssm', format('users/%s/org-kyb/%s.pdf', gen_random_uuid(), i), 'ssm.pdf'
    FROM generate_series(1, p_docs) AS i;
  RETURN v_org;
END $$;

CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;

DO $$
DECLARE
  v_now      timestamptz := now();
  v_org      uuid;
  v_due      uuid;   -- rejected 13 months ago, 2 documents: purged
  v_recent   uuid;   -- rejected 6 months ago: kept
  v_held     uuid;   -- ended 13 months ago, on hold: kept
  v_paying   uuid;   -- ended 13 months ago, payout in flight: kept
  v_empty    uuid;   -- ended 13 months ago, no documents: nothing to do
  v_second   uuid;   -- ended 12 months ago, 1 document: purged after v_due
  v_t        uuid;
  v_at       timestamptz;
  v_err      text;
  v_ids      uuid[];
  v_count    integer;
BEGIN
  -- ===== P1: the clock follows the application ==============================
  v_org := pg_temp.make_org('ODR REVIEWED', 'pending', 1);
  UPDATE organizations
    SET approval_status = 'rejected', reviewed_at = v_now - interval '2 days', rejection_reason = 'Blurry SSM'
    WHERE id = v_org;
  IF (SELECT partnership_ended_at FROM organizations WHERE id = v_org) IS DISTINCT FROM v_now - interval '2 days' THEN
    RAISE EXCEPTION 'P1 FAIL: a rejection did not start the clock at reviewed_at';
  END IF;

  UPDATE organizations SET approval_status = 'pending', reviewed_at = NULL, rejection_reason = NULL WHERE id = v_org;
  IF (SELECT partnership_ended_at FROM organizations WHERE id = v_org) IS NOT NULL THEN
    RAISE EXCEPTION 'P1 FAIL: resubmitting did not stop the clock';
  END IF;

  UPDATE organizations SET approval_status = 'approved', reviewed_at = v_now, rejection_reason = NULL WHERE id = v_org;
  IF (SELECT partnership_ended_at FROM organizations WHERE id = v_org) IS NOT NULL THEN
    RAISE EXCEPTION 'P1 FAIL: approval started the clock';
  END IF;
  RAISE NOTICE 'P1 PASS — rejection starts the clock, resubmission stops it, approval leaves it alone';

  -- ===== P2: ending an approved partnership ==================================
  v_at := end_organization_partnership(v_org, v_now - interval '1 hour');
  IF v_at IS DISTINCT FROM v_now - interval '1 hour'
     OR (SELECT partnership_ended_at FROM organizations WHERE id = v_org) IS DISTINCT FROM v_at THEN
    RAISE EXCEPTION 'P2 FAIL: end_organization_partnership recorded %', v_at;
  END IF;

  v_err := pg_temp.error_of(format($q$SELECT end_organization_partnership(%L)$q$, v_org));
  IF v_err IS NULL OR v_err NOT LIKE '%ORG_PARTNERSHIP_ALREADY_ENDED%' THEN
    RAISE EXCEPTION 'P2 FAIL: ending twice gave %', COALESCE(v_err, 'no error');
  END IF;

  v_due := pg_temp.make_org('ODR PENDING', 'pending', 0);
  v_err := pg_temp.error_of(format($q$SELECT end_organization_partnership(%L)$q$, v_due));
  IF v_err IS NULL OR v_err NOT LIKE '%ORG_PARTNERSHIP_NOT_ACTIVE: pending%' THEN
    RAISE EXCEPTION 'P2 FAIL: ending a pending application gave %', COALESCE(v_err, 'no error');
  END IF;

  v_recent := pg_temp.make_org('ODR APPROVED', 'approved', 0);
  v_err := pg_temp.error_of(format(
    $q$SELECT end_organization_partnership(%L, now() + interval '1 day')$q$, v_recent));
  IF v_err IS NULL OR v_err NOT LIKE '22023%' THEN
    RAISE EXCEPTION 'P2 FAIL: an end in the future gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'P2 PASS — only an approved, ongoing partnership can be ended, once, not in the future';

  -- ===== P3: soft deletion ===================================================
  v_org := pg_temp.make_org('ODR DELETED', 'approved', 0);
  UPDATE organizations SET deleted_at = v_now - interval '3 days' WHERE id = v_org;
  IF (SELECT partnership_ended_at FROM organizations WHERE id = v_org) IS DISTINCT FROM v_now - interval '3 days' THEN
    RAISE EXCEPTION 'P3 FAIL: soft deletion did not start the clock';
  END IF;

  v_org := pg_temp.make_org('ODR REJECTED THEN DELETED', 'pending', 0);
  UPDATE organizations SET approval_status = 'rejected', reviewed_at = v_now - interval '9 days', rejection_reason = 'Test rejection' WHERE id = v_org;
  UPDATE organizations SET deleted_at = v_now WHERE id = v_org;
  IF (SELECT partnership_ended_at FROM organizations WHERE id = v_org) IS DISTINCT FROM v_now - interval '9 days' THEN
    RAISE EXCEPTION 'P3 FAIL: soft deletion moved a clock that was already running';
  END IF;
  RAISE NOTICE 'P3 PASS — soft deletion starts the clock unless it already runs';

  -- ===== P4: the purge work list =============================================
  v_due    := pg_temp.make_org('ODR DUE',    'rejected', 2);
  v_recent := pg_temp.make_org('ODR RECENT', 'rejected', 1);
  v_held   := pg_temp.make_org('ODR HELD',   'approved', 1);
  v_paying := pg_temp.make_org('ODR PAYING', 'approved', 1);
  v_empty  := pg_temp.make_org('ODR EMPTY',  'approved', 0);
  v_second := pg_temp.make_org('ODR SECOND', 'approved', 1);

  UPDATE organizations SET partnership_ended_at = v_now - interval '13 months' WHERE id IN (v_due, v_held, v_paying, v_empty);
  UPDATE organizations SET partnership_ended_at = v_now - interval '6 months'  WHERE id = v_recent;
  UPDATE organizations SET partnership_ended_at = v_now - interval '12 months' WHERE id = v_second;

  INSERT INTO organization_document_holds (organization_id, reason) VALUES (v_held, 'Claw-back under clause 8');

  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline,
    format_type, rounds, pairing_system, base_minutes, increment_seconds, entry_fees, max_participants, status, slug, published_at, registration_closed_at
  ) VALUES (
    v_paying, 'ODR PAYING T', 'Venue', 'Selangor', 'Address',
    current_date - 400, current_date - 399, (current_date - 401)::timestamptz,
    'classical', 9, 'swiss',
    90, 30,
    '{"standard": {"amount_cents": 4000}}', 10, 'published', 't-' || gen_random_uuid(), LEAST(now(), ((current_date - 401)::timestamptz) - interval '1 day'), ((current_date - 401)::timestamptz)
  ) RETURNING id INTO v_t;
  INSERT INTO payouts (tournament_id, organization_id, recipient_organization_id, kind, amount_cents, approval)
    VALUES (v_t, v_paying, v_paying, 'automatic', 10000, 'approved');

  SELECT array_agg(DISTINCT p.organization_id), count(*) INTO v_ids, v_count
    FROM organization_documents_due_for_purge(20, v_now) p
    WHERE p.organization_id IN (v_due, v_recent, v_held, v_paying, v_empty, v_second);
  IF v_count <> 3 OR NOT (v_ids @> ARRAY[v_due, v_second] AND v_ids <@ ARRAY[v_due, v_second]) THEN
    RAISE EXCEPTION 'P4 FAIL: due were % (% documents), expected ODR DUE and ODR SECOND with 3', v_ids, v_count;
  END IF;

  UPDATE payouts SET status = 'failed', failure_reason = 'test', processed_at = v_now
    WHERE organization_id = v_paying;
  IF NOT EXISTS (
    SELECT 1 FROM organization_documents_due_for_purge(20, v_now) p WHERE p.organization_id = v_paying
  ) THEN
    RAISE EXCEPTION 'P4 FAIL: a settled payout still held the documents back';
  END IF;

  DELETE FROM organization_document_holds WHERE organization_id = v_held;
  IF NOT EXISTS (
    SELECT 1 FROM organization_documents_due_for_purge(20, v_now) p WHERE p.organization_id = v_held
  ) THEN
    RAISE EXCEPTION 'P4 FAIL: lifting the hold did not release the documents';
  END IF;
  RAISE NOTICE 'P4 PASS — only organizations past the cutoff with documents, no hold and no payout in flight are due';

  -- ===== P5: the limit counts organizations, oldest end first ================
  UPDATE organizations SET partnership_ended_at = v_now - interval '14 months' WHERE id = v_due;
  SELECT array_agg(DISTINCT p.organization_id), count(*) INTO v_ids, v_count
    FROM organization_documents_due_for_purge(1, v_now) p;
  IF v_ids IS DISTINCT FROM ARRAY[v_due] OR v_count <> 2 THEN
    RAISE EXCEPTION 'P5 FAIL: p_limit 1 returned % (% documents), expected ODR DUE with 2', v_ids, v_count;
  END IF;
  RAISE NOTICE 'P5 PASS — p_limit caps organizations, not documents';

  -- ===== P6: no orphaned files ===============================================
  v_err := pg_temp.error_of(format($q$DELETE FROM organizations WHERE id = %L$q$, v_due));
  IF v_err IS NULL OR v_err NOT LIKE '23503%organization_documents%' THEN
    RAISE EXCEPTION 'P6 FAIL: hard-deleting an organization with documents gave %', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'P6 PASS — an organization with documents can''t be hard-deleted';

  -- ===== P7: service role only ===============================================
  SET LOCAL ROLE authenticated;
  v_err := pg_temp.error_of('SELECT * FROM organization_document_holds');
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'P7 FAIL: a client could read the holds (%)', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.error_of('SELECT * FROM organization_documents_due_for_purge()');
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RESET ROLE;
    RAISE EXCEPTION 'P7 FAIL: a client could list documents due for purge (%)', COALESCE(v_err, 'no error');
  END IF;
  v_err := pg_temp.error_of(format($q$SELECT end_organization_partnership(%L)$q$, v_second));
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE '42501%' THEN
    RAISE EXCEPTION 'P7 FAIL: a client could end a partnership (%)', COALESCE(v_err, 'no error');
  END IF;
  RAISE NOTICE 'P7 PASS — clients can neither read the holds nor call the functions';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
