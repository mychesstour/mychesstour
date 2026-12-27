-- =============================================================================
-- organization_documents: storage (#1098)
-- organization-documents/users/{user_id}/org-kyb/{uuid}.{ext}: business
-- verification documents, NOT public. Read only by the uploader or a
-- platform admin (through a server-generated signed URL).
--
-- User-scoped, not organization-scoped, because at upload time the
-- organization doesn't exist yet: create_organization_application creates it
-- in the same transaction that registers these paths. The path prefix is
-- re-checked when a path is registered: storage RLS stops a user writing
-- outside their folder, but only the API can stop them claiming someone
-- else's path as their document.
--
-- Same limits as oku-documents (5MB; png/jpeg/webp/pdf), and no DELETE
-- policy for the same reason: a registered document must stay the object that
-- passed validation until an admin has reviewed it.
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'organization-documents', 'organization-documents', false, 5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
  SET file_size_limit    = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE POLICY "Users can upload own org document"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'organization-documents'
  AND (storage.foldername(name))[1] = 'users'
  AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
);

CREATE POLICY "Org documents readable by uploader or admin"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'organization-documents'
  AND (
    ((storage.foldername(name))[1] = 'users'
     AND (storage.foldername(name))[2] = (SELECT auth.uid())::text)
    OR has_global_permission('platform.org_application.read')
  )
);
