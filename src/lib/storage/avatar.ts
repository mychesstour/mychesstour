export const AVATAR_BUCKET = "avatars";

type AvatarOwner = "players" | "organizations";

export function avatarUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  return `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${AVATAR_BUCKET}/${path}`;
}

export function isOwnAvatarPath(
  path: unknown,
  owner: AvatarOwner,
  ownerId: string,
): path is string {
  if (typeof path !== "string") return false;
  const prefix = `${owner}/${ownerId}/`;
  if (!path.startsWith(prefix)) return false;
  const file = path.slice(prefix.length);
  return file !== "" && !file.includes("/") && file !== "." && file !== "..";
}
