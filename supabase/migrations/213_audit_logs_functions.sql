-- =============================================================================
-- audit_logs: functions (#1093)
--
-- prune_audit_logs and purge_account_audit_logs come with payments (#1112):
-- both read tables that don't exist yet.
-- =============================================================================

-- audit_logs stores full row snapshots, so any sensitive column is copied
-- verbatim into a table that outlives the row it came from. This masks the
-- listed keys down to a last-4 suffix, keeping the snapshot useful for "did
-- this value change?" without retaining the secret itself. Keys absent from
-- the row are ignored; NULL values stay NULL so the trail still tells
-- "cleared" from "set to something".
--
-- Idempotent: a value already in masked form ('****' plus at most 4
-- characters) is left alone, so re-applying it changes nothing. The shape
-- test can't smuggle a raw value past redaction: anything that passes it
-- already shows no more than the 4 characters masking would keep.
CREATE FUNCTION redact_jsonb_columns(p_data jsonb, p_cols text[])
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_data IS NULL THEN NULL
    ELSE (
      SELECT jsonb_object_agg(
        e.key,
        CASE
          WHEN e.key = ANY(p_cols) AND jsonb_typeof(e.value) = 'string'
               AND (e.value #>> '{}') !~ '^\*{4}.{0,4}$'
            THEN to_jsonb('****' || right(e.value #>> '{}', 4))
          ELSE e.value
        END
      )
      FROM jsonb_each(p_data) AS e(key, value)
    )
  END;
$$;

-- Filenames and storage paths need their own rule. Keeping the last 4
-- characters is only "just the extension" when the name ends in one: an
-- upload called "MyKad 880101-14-5678" would keep the last four IC digits,
-- and everything after a path's folder prefix is chosen by the client. So the
-- only thing that survives is an extension the buckets accept
-- (png/jpg/jpeg/webp/pdf), lower-cased; anything else masks to a bare '****'.
-- Idempotent by construction.
CREATE FUNCTION redact_jsonb_filenames(p_data jsonb, p_cols text[])
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_data IS NULL THEN NULL
    ELSE (
      SELECT jsonb_object_agg(
        e.key,
        CASE
          WHEN e.key = ANY(p_cols) AND jsonb_typeof(e.value) = 'string'
            THEN to_jsonb('****' || COALESCE(
              '.' || substring(lower(e.value #>> '{}') FROM '\.(png|jpe?g|webp|pdf)$'),
              ''))
          ELSE e.value
        END
      )
      FROM jsonb_each(p_data) AS e(key, value)
    )
  END;
$$;

-- What gets masked in each audited table's snapshot: the one place that
-- decides it, called by audit_trigger_func on the way in. Tables not listed
-- come back unchanged. A new sensitive column belongs here in the same
-- migration that adds it.
--   organization_bank_accounts.account_number: masked to the last 4 digits,
--     as the row's own redaction does.
--   oku_verifications.document_path: left out of the snapshot. It is
--     capability-bearing (anyone holding it can be issued a signed URL to the
--     card) and the card is health data.
--   organization_documents.storage_path, original_filename: capability-
--     bearing, and an uploader's file name for an identity document is often
--     the IC number or full name. Filename rule: only the extension survives.
--   organization_invitations, helper_invitations, account_handover
--     token_hash: a hash of a live link token; masked so the trail can't be
--     used to match a token.
CREATE FUNCTION redact_audit_snapshot(p_table_name text, p_data jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_table_name
    WHEN 'oku_verifications' THEN
      p_data - 'document_path'
    WHEN 'organization_bank_accounts' THEN
      redact_jsonb_columns(p_data, ARRAY['account_number'])
    WHEN 'organization_documents' THEN
      redact_jsonb_filenames(p_data, ARRAY['storage_path', 'original_filename'])
    WHEN 'organization_invitations' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    WHEN 'helper_invitations' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    WHEN 'account_handover' THEN
      redact_jsonb_columns(p_data, ARRAY['token_hash'])
    ELSE p_data
  END;
$$;

-- Generic trigger for every audited table.
-- TG_ARGV[0]: the column that identifies the row in record_id (default 'id';
-- player_id for the one-row-per-player tables, user_id for staff and global
-- roles).
-- organization_id, for RLS scoping, comes from the row itself: the
-- organization's own id, else an organization_id column, else the
-- organization of the row's tournament_id, else of its registration_id. It
-- is left NULL when that organization no longer exists: the organization's
-- own DELETE, and its children deleted by the cascade, are logged after the
-- row is gone, and the foreign key would refuse them.
-- changed_by is the signed-in user, else (for the service role) the
-- app.audit_actor setting or the x-audit-actor request header, if it names a
-- user. context is app.audit_context, else x-audit-context, else 'trigger'.
-- An update of registrations that only moves current_payment_id writes no row.
CREATE FUNCTION audit_trigger_func()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_record_id  text;
  v_org_id     uuid;
  v_old        jsonb;
  v_new        jsonb;
  v_row        jsonb;
  v_changed_by uuid;
  v_pk_col     text := COALESCE(TG_ARGV[0], 'id');
  v_claims     jsonb := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_headers    jsonb;
  v_actor      text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := to_jsonb(OLD);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := to_jsonb(NEW);
  END IF;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'registrations'
     AND (v_old - 'current_payment_id') = (v_new - 'current_payment_id') THEN
    RETURN NEW;
  END IF;

  v_row := COALESCE(v_new, v_old);
  v_record_id := v_row ->> v_pk_col;

  IF TG_TABLE_NAME = 'organizations' THEN
    v_org_id := v_record_id::uuid;
  ELSIF v_row ? 'organization_id' THEN
    v_org_id := (v_row ->> 'organization_id')::uuid;
  ELSIF v_row ? 'tournament_id' THEN
    SELECT t.organization_id INTO v_org_id
    FROM tournaments t
    WHERE t.id = (v_row ->> 'tournament_id')::uuid;
  ELSIF v_row ? 'registration_id' THEN
    SELECT t.organization_id INTO v_org_id
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = (v_row ->> 'registration_id')::uuid;
  END IF;

  IF v_org_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = v_org_id) THEN
    v_org_id := NULL;
  END IF;

  v_old := redact_audit_snapshot(TG_TABLE_NAME, v_old);
  v_new := redact_audit_snapshot(TG_TABLE_NAME, v_new);

  IF v_claims ->> 'role' = 'service_role' THEN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  END IF;

  SELECT u.id INTO v_changed_by
  FROM public.users u
  WHERE u.id = NULLIF(v_claims ->> 'sub', '')::uuid;

  IF v_changed_by IS NULL THEN
    v_actor := COALESCE(
      NULLIF(current_setting('app.audit_actor', true), ''),
      v_headers ->> 'x-audit-actor'
    );
    IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT u.id INTO v_changed_by FROM public.users u WHERE u.id = v_actor::uuid;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (table_name, record_id, action, changed_by, organization_id, context, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    v_record_id,
    TG_OP::audit_action,
    v_changed_by,
    v_org_id,
    left(COALESCE(
      NULLIF(current_setting('app.audit_context', true), ''),
      NULLIF(v_headers ->> 'x-audit-context', ''),
      'trigger'
    ), 100),
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE EXECUTE ON FUNCTION audit_trigger_func() FROM PUBLIC, anon, authenticated;

-- Account deletion (#503): replaces every key of a snapshot except the listed
-- ones with '[anonymised]'. An allowlist rather than a list of personal
-- columns, so a column added later is anonymised by default.
-- purge_account_audit_logs (#1112) decides which keys survive.
CREATE FUNCTION anonymise_jsonb_except(p_data jsonb, p_keep text[])
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_data IS NULL THEN NULL
    ELSE (
      SELECT jsonb_object_agg(
        e.key,
        CASE WHEN e.key = ANY(p_keep) THEN e.value ELSE to_jsonb('[anonymised]'::text) END
      )
      FROM jsonb_each(p_data) AS e(key, value)
    )
  END;
$$;

-- How long audit rows of each table are kept (#507): 7 years for money, 1 year
-- for everything else. prune_audit_logs (#1112) deletes past it.
--   Money is the records themselves, the terms they were made under and the
--   evidence for them: what a player paid for (tournaments, fees, prizes), the
--   account a payout went to, the cancellation or date change behind a refund.
--   A registration counts as money once it was confirmed, whatever happened to
--   it later and even if the entry was free (scope 'paid'). One that never got
--   that far, because the checkout failed, expired or was cancelled, is kept
--   1 year (scope 'unpaid'), and never deleted before its tournament's
--   registration closes: until then the player can still pay on it.
-- Every audited table has a row here; audit_log_retention.sql fails for one
-- that doesn't, so a newly audited table can't be kept for ever by accident.
CREATE FUNCTION audit_log_retention()
RETURNS TABLE (audited_table text, keep_for interval, scope text)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  VALUES
    ('chargebacks',                      interval '7 years', 'all'),
    ('checkout_attempts',                interval '7 years', 'all'),
    ('commission_rates',                 interval '7 years', 'all'),
    ('early_payout_requests',            interval '7 years', 'all'),
    ('organization_bank_accounts',       interval '7 years', 'all'),
    ('organization_pricing_plans',       interval '7 years', 'all'),
    ('payments',                         interval '7 years', 'all'),
    ('payouts',                          interval '7 years', 'all'),
    ('refunds',                          interval '7 years', 'all'),
    ('registrations',                    interval '7 years', 'paid'),
    ('tournament_cancellation_requests', interval '7 years', 'all'),
    ('tournament_details',               interval '7 years', 'all'),
    ('tournament_entry_fees',            interval '7 years', 'all'),
    ('tournament_prizes',                interval '7 years', 'all'),
    ('tournament_reschedule_requests',   interval '7 years', 'all'),
    ('tournament_reschedule_responses',  interval '7 years', 'all'),
    ('tournaments',                      interval '7 years', 'all'),
    ('account_handover',                 interval '1 year',  'all'),
    ('guardianships',                    interval '1 year',  'all'),
    ('helper_invitations',               interval '1 year',  'all'),
    ('oku_verifications',                interval '1 year',  'all'),
    ('organization_applications',        interval '1 year',  'all'),
    ('organization_documents',           interval '1 year',  'all'),
    ('organization_invitations',         interval '1 year',  'all'),
    ('organization_staff',               interval '1 year',  'all'),
    ('organizations',                    interval '1 year',  'all'),
    ('player_details',                   interval '1 year',  'all'),
    ('players',                          interval '1 year',  'all'),
    ('profile_claim_requests',           interval '1 year',  'all'),
    ('registrations',                    interval '1 year',  'unpaid'),
    ('user_global_roles',                interval '1 year',  'all'),
    ('users',                            interval '1 year',  'all');
$$;

REVOKE EXECUTE ON FUNCTION audit_log_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION audit_log_retention() TO service_role;

-- The audit_logs table's size, for monitoring.
CREATE FUNCTION audit_logs_storage()
RETURNS TABLE (total_bytes bigint, estimated_rows bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT pg_total_relation_size('public.audit_logs'::regclass),
         GREATEST(c.reltuples, 0)::bigint
  FROM pg_class c
  WHERE c.oid = 'public.audit_logs'::regclass;
$$;

REVOKE EXECUTE ON FUNCTION audit_logs_storage() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION audit_logs_storage() TO service_role;
