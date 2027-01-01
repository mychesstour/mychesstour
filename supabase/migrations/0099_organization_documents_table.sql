-- =============================================================================
-- organization_documents (#1098)
-- Business verification uploads (SSM/ROS extracts, letters, ID) for an
-- organization's application. Files live in the private
-- organization-documents bucket (0103). No document type any more: the
-- reviewer reads the file. Files and rows are purged 6 months after
-- the organization is soft-deleted (30 days if it never published), or 30 days after its application is rejected
-- if it hasn't been sent again (organization_documents_due_for_purge, #1118).
-- =============================================================================

CREATE TABLE organization_documents (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL,
  storage_path      text NOT NULL,
  original_filename varchar(255),
  uploaded_by       uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT organization_documents_pkey PRIMARY KEY (id),
  CONSTRAINT organization_documents_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organization_documents_uploaded_by_fkey FOREIGN KEY (uploaded_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_organization_documents_storage_path UNIQUE (storage_path)
);
