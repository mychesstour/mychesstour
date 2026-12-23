-- =============================================================================
-- organization_staff: storage (#1099)
-- Organization logos: avatars/organizations/{organization_id}/{filename},
-- written by staff with org.update. The folder must be a uuid before it is
-- cast, so a malformed path is refused rather than raising.
-- =============================================================================

CREATE POLICY "Org managers can manage org avatar"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = 'organizations'
  AND CASE
        WHEN (storage.foldername(name))[2]
             ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN has_org_permission(((storage.foldername(name))[2])::uuid, 'org.update')
        ELSE false
      END
);

CREATE POLICY "Org managers can delete org avatar"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = 'organizations'
  AND CASE
        WHEN (storage.foldername(name))[2]
             ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN has_org_permission(((storage.foldername(name))[2])::uuid, 'org.update')
        ELSE false
      END
);
