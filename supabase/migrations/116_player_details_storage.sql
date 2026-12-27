-- =============================================================================
-- player_details: storage (#1083)
-- The public avatars bucket. Players' avatars are at
-- avatars/players/{player_id}/{filename} (players.avatar_path), organizations'
-- logos at avatars/organizations/{org_id}/{filename} (organizations.avatar_path).
-- The upload and delete policies need can_act_for (guardianships) and
-- has_org_permission (organization_staff), so they come with those tables.
-- =============================================================================

INSERT INTO storage.buckets (id, name, public)
VALUES ('avatars', 'avatars', true)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Avatars are publicly readable"
ON storage.objects FOR SELECT
TO public
USING (bucket_id = 'avatars');
