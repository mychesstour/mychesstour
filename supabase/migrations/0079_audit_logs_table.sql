-- =============================================================================
-- audit_logs (#1093)
-- Trigger-based audit trail of regulated tables (PDPA): before/after row
-- snapshots written by the audit_trail trigger (audit_trigger_func, 0080).
-- Audited: a table where someone can change a row in a way the platform may
-- have to explain later, to a regulator, a payment dispute or the person
-- whose data it is. Each audited table gets its audit_trail trigger in its own
-- files; the tables before this one get theirs in 0081. Sensitive columns are
-- masked in the snapshots (redact_audit_snapshot). record_id is text so it
-- can hold any primary key.
-- =============================================================================

CREATE TYPE audit_action AS ENUM ('INSERT', 'UPDATE', 'DELETE');

CREATE TABLE audit_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY,
  table_name      varchar(50) NOT NULL,
  record_id       text NOT NULL,
  action          audit_action NOT NULL,
  changed_by      uuid,
  organization_id uuid,
  context         varchar(100) NOT NULL DEFAULT 'trigger',
  old_data        jsonb,
  new_data        jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT audit_logs_pkey PRIMARY KEY (id),
  CONSTRAINT audit_logs_changed_by_fkey FOREIGN KEY (changed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT audit_logs_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE SET NULL
);
