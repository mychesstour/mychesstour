-- =============================================================================
-- Store avatar object paths instead of full URLs (#963, from the #861 review).
--
-- users.avatar_url and organizations.avatar_url held the full public URL,
-- including the Supabase project URL. Moving the project or putting storage on
-- a custom domain would break every stored avatar. Both become avatar_path:
-- the object's path in the public avatars bucket, e.g. users/{id}/{file}. The
-- app builds the URL on read, like oku_document_path and the organization
-- documents already do.
--
-- Existing rows keep the part after /storage/v1/object/public/avatars/. A value
-- that isn't one of our avatar URLs, or that points outside the owner's own
-- folder, becomes NULL: the storage policies in 005_bucket_policies.sql never
-- let anyone upload there, so it can't be an avatar we serve.
--
-- The CHECKs hold each path to a single file directly in the owner's folder,
-- the same rule the API applies, so the database can't be pointed at another
-- user's or organization's file.
-- =============================================================================

UPDATE users
   SET avatar_url = substring(avatar_url FROM '/storage/v1/object/public/avatars/(.+)$')
 WHERE avatar_url IS NOT NULL;

UPDATE users
   SET avatar_url = NULL
 WHERE avatar_url IS NOT NULL
   AND avatar_url !~ ('^users/' || id::text || '/[^/]+$');

ALTER TABLE users RENAME COLUMN avatar_url TO avatar_path;

ALTER TABLE users
  ADD CONSTRAINT chk_users_avatar_path_own_folder
  CHECK (avatar_path IS NULL OR avatar_path ~ ('^users/' || id::text || '/[^/]+$'));

UPDATE organizations
   SET avatar_url = substring(avatar_url FROM '/storage/v1/object/public/avatars/(.+)$')
 WHERE avatar_url IS NOT NULL;

UPDATE organizations
   SET avatar_url = NULL
 WHERE avatar_url IS NOT NULL
   AND avatar_url !~ ('^organizations/' || id::text || '/[^/]+$');

ALTER TABLE organizations RENAME COLUMN avatar_url TO avatar_path;

ALTER TABLE organizations
  ADD CONSTRAINT chk_organizations_avatar_path_own_folder
  CHECK (avatar_path IS NULL OR avatar_path ~ ('^organizations/' || id::text || '/[^/]+$'));
