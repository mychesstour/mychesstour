-- =============================================================================
-- guardianships: storage (#1087)
-- The avatars upload/delete policies and the oku-documents bucket and
-- policies, which call can_act_for.
--
-- Avatars: avatars/players/{player_id}/{filename}. The folder must be a uuid
-- before it is cast, so a malformed path is refused rather than raising.
--
-- OKU documents: oku-documents/players/{player_id}/oku/{filename}. Sensitive
-- health data, NOT public: read only by the player, those acting for them
-- (can_act_for), or a platform admin (through a server-generated signed URL).
-- file_size_limit and allowed_mime_types make Storage itself reject an
-- oversized or unsupported upload, so the API's assertUploadedObject check is
-- a second line rather than the only one; they mirror the route's constants
-- (5MB; png/jpeg/webp/pdf). DO UPDATE so the limits also land on a bucket row
-- that already exists.
--
-- No DELETE (or UPDATE) policy on oku-documents, deliberately. With INSERT
-- alone an object can't change once it exists: an upload to a taken name
-- fails, and there is no way to remove it first. The API validates the object
-- once, when its path is registered, and the admin's signed URL later serves
-- whatever sits at that path, so delete-then-reupload under the same name
-- would swap in a file that never passed that check. Every upload, including a
-- re-upload after rejection, goes to a fresh timestamped path.
-- =============================================================================

CREATE POLICY "Users can manage own avatar"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = 'players'
  AND CASE
        WHEN (storage.foldername(name))[2]
             ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN can_act_for(((storage.foldername(name))[2])::uuid)
        ELSE false
      END
);

CREATE POLICY "Users can delete own avatar"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = 'players'
  AND CASE
        WHEN (storage.foldername(name))[2]
             ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN can_act_for(((storage.foldername(name))[2])::uuid)
        ELSE false
      END
);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'oku-documents', 'oku-documents', false, 5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
  SET file_size_limit    = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- The player, or someone acting for them, can upload the player's OKU card,
-- and only once the player's health-data consent is on record (#451, possibly
-- recorded on their behalf, #717). The card is health data the moment it
-- lands in this bucket, before any API route sees it, so the consent check
-- sits here rather than in the API alone.
CREATE POLICY "Players and those acting for them can upload an OKU document"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'oku-documents'
  AND (storage.foldername(name))[1] = 'players'
  AND CASE
        WHEN (storage.foldername(name))[2]
             ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN can_act_for(((storage.foldername(name))[2])::uuid)
             AND has_sensitive_data_consent(((storage.foldername(name))[2])::uuid, 'health')
        ELSE false
      END
);

CREATE POLICY "OKU documents readable by those acting for the player or admin"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'oku-documents'
  AND (
    CASE
      WHEN (storage.foldername(name))[1] = 'players'
           AND (storage.foldername(name))[2]
               ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN can_act_for(((storage.foldername(name))[2])::uuid)
      ELSE false
    END
    OR has_global_permission('platform.oku.read')
  )
);
