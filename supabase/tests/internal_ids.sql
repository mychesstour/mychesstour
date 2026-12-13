-- =============================================================================
-- Regression test: internal ids sized to their tables, natural keys in place
-- of unused surrogate ids, and unused indexes gone (#955).
--
-- Covers:
--   K1  ids that never leave the server are identity integers of the right
--       size, and role_id / permission_id follow roles and permissions
--   K2  tournament_schedule_items, prize_funder_contacts and waitlist have no
--       id; their primary keys are the natural keys
--   K3  set_prize_funder_contacts upserts on funder_key: a funder re-entered
--       in another case or with spaces updates the one row
--   K4  a schedule item's audit row is keyed by its tournament
--   K5  the four redundant or unused indexes are gone
--
-- HOW TO RUN: paste into the Supabase SQL editor (service role) AFTER applying
-- the current migrations. Runs inside a transaction that ROLLBACKs and keeps
-- nothing. A failing assertion RAISEs; on success it prints "ALL SCENARIOS
-- PASSED" via NOTICE.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_expected text[][] := ARRAY[
    ['account_claims', 'id', 'integer'],
    ['organization_application_events', 'id', 'integer'],
    ['sensitive_data_consents', 'id', 'integer'],
    ['roles', 'id', 'smallint'],
    ['permissions', 'id', 'smallint'],
    ['role_permissions', 'role_id', 'smallint'],
    ['role_permissions', 'permission_id', 'smallint'],
    ['user_global_roles', 'role_id', 'smallint'],
    ['organization_memberships', 'role_id', 'smallint'],
    ['organization_invitations', 'role_id', 'smallint']
  ];
  v_i     integer;
  v_type  text;
  v_pk    text;
  v_org   uuid;
  v_t     uuid;
  v_count integer;
  v_email text;
BEGIN
  -- ===== K1 ===============================================================
  FOR v_i IN 1 .. array_length(v_expected, 1) LOOP
    SELECT data_type INTO v_type
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = v_expected[v_i][1]
       AND column_name = v_expected[v_i][2];
    IF v_type IS DISTINCT FROM v_expected[v_i][3] THEN
      RAISE EXCEPTION 'K1 FAIL: %.% is %, expected %',
        v_expected[v_i][1], v_expected[v_i][2], v_type, v_expected[v_i][3];
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name IN ('account_claims', 'organization_application_events')
       AND column_name = 'id' AND is_identity <> 'YES'
  ) THEN
    RAISE EXCEPTION 'K1 FAIL: a replaced id is not an identity column';
  END IF;
  RAISE NOTICE 'K1 PASS — internal ids are sized identity integers';

  -- ===== K2 ===============================================================
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'id'
       AND table_name IN ('tournament_schedule_items', 'prize_funder_contacts', 'waitlist')
  ) THEN
    RAISE EXCEPTION 'K2 FAIL: a natural-key table still has an id';
  END IF;
  FOR v_pk, v_type IN
    SELECT c.conrelid::regclass::text, pg_get_constraintdef(c.oid)
      FROM pg_constraint c
     WHERE c.contype = 'p'
       AND c.conrelid IN ('tournament_schedule_items'::regclass,
                          'prize_funder_contacts'::regclass,
                          'waitlist'::regclass)
  LOOP
    IF v_type <> (CASE v_pk
                    WHEN 'tournament_schedule_items' THEN 'PRIMARY KEY (tournament_id, sort_order)'
                    WHEN 'prize_funder_contacts' THEN 'PRIMARY KEY (tournament_id, funder_key)'
                    WHEN 'waitlist' THEN 'PRIMARY KEY (email)'
                  END) THEN
      RAISE EXCEPTION 'K2 FAIL: % has %', v_pk, v_type;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_constraint
       WHERE contype = 'p'
         AND conrelid IN ('tournament_schedule_items'::regclass,
                          'prize_funder_contacts'::regclass,
                          'waitlist'::regclass)) <> 3 THEN
    RAISE EXCEPTION 'K2 FAIL: a natural-key table has no primary key';
  END IF;
  RAISE NOTICE 'K2 PASS — natural keys replace the surrogate ids';

  -- ===== K3 ===============================================================
  INSERT INTO organizations (name, entity_type) VALUES ('KEYS ORG', 'individual') RETURNING id INTO v_org;
  INSERT INTO tournaments (
    organization_id, name, venue_name, venue_state, venue_address,
    start_date, end_date, registration_deadline, entry_fees, max_participants
  ) VALUES (
    v_org, 'KEYS T', 'Venue', 'Selangor', 'Address',
    current_date + 30, current_date + 31, now() + interval '20 days',
    '{"standard": {"amount_cents": 4000}}', 100
  ) RETURNING id INTO v_t;

  PERFORM set_prize_funder_contacts(v_t,
    '[{"funder_name": "Acme Sdn Bhd", "funder_email": "a@acme.test"}]');
  PERFORM set_prize_funder_contacts(v_t,
    '[{"funder_name": "  ACME sdn bhd ", "funder_email": "b@acme.test"}]');
  SELECT count(*), max(funder_email) INTO v_count, v_email
    FROM prize_funder_contacts WHERE tournament_id = v_t;
  IF v_count <> 1 OR v_email <> 'b@acme.test' THEN
    RAISE EXCEPTION 'K3 FAIL: % rows, email %', v_count, v_email;
  END IF;
  RAISE NOTICE 'K3 PASS — funder contacts upsert on funder_key';

  -- ===== K4 ===============================================================
  INSERT INTO tournament_schedule_items (tournament_id, title, starts_at, ends_at, sort_order)
    VALUES (v_t, 'Round 1', (current_date + 30) + time '09:00', (current_date + 30) + time '12:00', 0);
  IF NOT EXISTS (
    SELECT 1 FROM audit_logs
     WHERE table_name = 'tournament_schedule_items'
       AND action = 'INSERT' AND record_id = v_t::text
  ) THEN
    RAISE EXCEPTION 'K4 FAIL: the schedule item''s audit row isn''t keyed by its tournament';
  END IF;
  RAISE NOTICE 'K4 PASS — schedule audit rows are keyed by tournament';

  -- ===== K5 ===============================================================
  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public'
     AND indexname IN ('idx_permissions_key', 'idx_guardianships_guardian_active',
                       'idx_sensitive_data_consents_granted_by', 'idx_org_memberships_role');
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'K5 FAIL: % of the dropped indexes remain', v_count;
  END IF;
  RAISE NOTICE 'K5 PASS — the redundant and unused indexes are gone';

  RAISE NOTICE 'ALL SCENARIOS PASSED';
END $$;

ROLLBACK;
