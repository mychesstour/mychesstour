-- =============================================================================
-- Size internal ids to their tables and drop unused surrogate keys (#955, from
-- the #861 review). The rules:
--   - a table whose id never leaves the server uses an identity integer sized
--     to how big it can grow, not uuid;
--   - a table that nothing references and that has a natural key gets no
--     surrogate id;
--   - an FK gets an index only if queries filter on it or its parent rows are
--     deleted in normal flows.
--
-- Ids
--   account_claims.id                   uuid    -> integer identity
--   organization_application_events.id  uuid    -> integer identity
--   sensitive_data_consents.id          bigint  -> integer identity
--   roles.id, permissions.id            integer -> smallint identity, with
--     role_id / permission_id in role_permissions, user_global_roles,
--     organization_memberships and organization_invitations
--   The uuid ids are replaced, not converted: existing rows are numbered
--   afresh. Nothing references them, and no id of either table leaves the
--   server. Audit rows written before this keep the old uuid as record_id.
--
-- Natural keys
--   tournament_schedule_items: no id. PRIMARY KEY (tournament_id, sort_order),
--     which replaces uniq_schedule_sort_order. The audit trigger records
--     tournament_id as the record id.
--   prize_funder_contacts: no id. A generated funder_key
--     (lower(btrim(funder_name))) and PRIMARY KEY (tournament_id, funder_key)
--     replace uniq_prize_funder_contact; set_prize_funder_contacts upserts on
--     the key.
--   waitlist: no id. PRIMARY KEY (email). The production table on master
--     still has its uuid id and needs the same change there.
--
-- Indexes dropped
--   idx_permissions_key                     duplicates the UNIQUE on key
--   idx_guardianships_guardian_active       covered by uq_guardianship_pair
--   idx_sensitive_data_consents_granted_by  never queried
--   idx_org_memberships_role                never queried; roles are never
--                                           deleted
--
-- Account claims are server-only: nothing reads them with a user client, so
-- the guardian's SELECT policy and the column grant to authenticated go.
-- =============================================================================

-- ---- account_claims ---------------------------------------------------------

DROP POLICY "Guardian can view the claims they started" ON account_claims;
REVOKE ALL ON account_claims FROM authenticated;

ALTER TABLE account_claims DROP COLUMN id;
ALTER TABLE account_claims
  ADD COLUMN id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

-- ---- organization_application_events ----------------------------------------

ALTER TABLE organization_application_events DROP COLUMN id;
ALTER TABLE organization_application_events
  ADD COLUMN id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

-- ---- sensitive_data_consents ------------------------------------------------

ALTER TABLE sensitive_data_consents ALTER COLUMN id TYPE integer;
DROP INDEX idx_sensitive_data_consents_granted_by;

-- ---- roles and permissions --------------------------------------------------

ALTER TABLE roles ALTER COLUMN id TYPE smallint;
ALTER TABLE permissions ALTER COLUMN id TYPE smallint;
ALTER TABLE role_permissions
  ALTER COLUMN role_id TYPE smallint,
  ALTER COLUMN permission_id TYPE smallint;
ALTER TABLE user_global_roles ALTER COLUMN role_id TYPE smallint;
ALTER TABLE organization_memberships ALTER COLUMN role_id TYPE smallint;
ALTER TABLE organization_invitations ALTER COLUMN role_id TYPE smallint;

DROP INDEX idx_permissions_key;
DROP INDEX idx_org_memberships_role;

-- ---- guardianships ----------------------------------------------------------

DROP INDEX idx_guardianships_guardian_active;

-- ---- tournament_schedule_items ----------------------------------------------

ALTER TABLE tournament_schedule_items DROP COLUMN id;
ALTER TABLE tournament_schedule_items DROP CONSTRAINT uniq_schedule_sort_order;
ALTER TABLE tournament_schedule_items ADD PRIMARY KEY (tournament_id, sort_order);

DROP TRIGGER audit_trail ON tournament_schedule_items;
CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON tournament_schedule_items
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('tournament_id');

-- ---- prize_funder_contacts --------------------------------------------------

ALTER TABLE prize_funder_contacts DROP COLUMN id;
ALTER TABLE prize_funder_contacts
  ADD COLUMN funder_key varchar(255) GENERATED ALWAYS AS (lower(btrim(funder_name))) STORED;
DROP INDEX uniq_prize_funder_contact;
ALTER TABLE prize_funder_contacts ADD PRIMARY KEY (tournament_id, funder_key);

CREATE OR REPLACE FUNCTION set_prize_funder_contacts(p_tournament_id uuid, p_contacts jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_contacts jsonb := COALESCE(p_contacts, '[]'::jsonb);
  v_count    integer;
BEGIN
  PERFORM 1 FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(v_contacts) <> 'array' THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: not a list' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_contacts) x
    WHERE COALESCE(btrim(x->>'funder_name'), '') = ''
       OR length(btrim(x->>'funder_name')) > 255
  ) THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: funder name required' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_contacts) x
    WHERE x->>'funder_email' IS NULL
       OR length(btrim(x->>'funder_email')) > 255
       OR btrim(x->>'funder_email') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ) THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: invalid email' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_contacts) x
    GROUP BY lower(btrim(x->>'funder_name')) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'PRIZE_FUNDER_CONTACT_INVALID: duplicate funder' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM prize_funder_contacts c
  WHERE c.tournament_id = p_tournament_id
    AND c.funder_key NOT IN (
      SELECT lower(btrim(x->>'funder_name')) FROM jsonb_array_elements(v_contacts) x
    );

  INSERT INTO prize_funder_contacts (tournament_id, funder_name, funder_email)
  SELECT p_tournament_id, btrim(x->>'funder_name'), lower(btrim(x->>'funder_email'))
  FROM jsonb_array_elements(v_contacts) x
  ON CONFLICT (tournament_id, funder_key)
  DO UPDATE SET funder_name  = EXCLUDED.funder_name,
                funder_email = EXCLUDED.funder_email
  WHERE prize_funder_contacts.funder_name  IS DISTINCT FROM EXCLUDED.funder_name
     OR prize_funder_contacts.funder_email IS DISTINCT FROM EXCLUDED.funder_email;

  v_count := jsonb_array_length(v_contacts);
  RETURN v_count;
END;
$function$;

-- ---- waitlist ---------------------------------------------------------------

ALTER TABLE waitlist DROP COLUMN id;
ALTER TABLE waitlist DROP CONSTRAINT waitlist_email_key;
ALTER TABLE waitlist ADD PRIMARY KEY (email);
