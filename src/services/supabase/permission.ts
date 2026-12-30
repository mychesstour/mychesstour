import { cache } from "react";
import { createClient } from "@/services/supabase/server";
import {
  lookupAppPlayerId,
  lookupAppUserId,
} from "@/services/supabase/identity";
import { noteAuditActor } from "@/services/supabase/audit-context";
import type { UserOrganization } from "@/lib/auth/roles";
import { avatarUrl } from "@/lib/storage/avatar";

export type AuthIdentity = {
  id: string;
  authUserId: string;
  email: string;
  userMetadata: Record<string, unknown>;
  role?: string;
};

async function resolveAuthClaims(): Promise<AuthIdentity | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims) return null;

  const appUserId = await lookupAppUserId(claims.sub);

  if (!appUserId) {
    console.error("Authenticated session has no public.users row", claims.sub);
    return null;
  }

  return {
    id: appUserId,
    authUserId: claims.sub,
    email: claims.email ?? "",
    userMetadata: (claims.user_metadata as Record<string, unknown>) ?? {},
    role: claims.role,
  };
}

const resolveAuthClaimsOnce = cache(resolveAuthClaims);

export async function getAuthClaims(): Promise<AuthIdentity | null> {
  const claims = await resolveAuthClaimsOnce();
  if (claims) noteAuditActor(claims.id);
  return claims;
}

export async function getAppUserId(): Promise<string | null> {
  return (await getAuthClaims())?.id ?? null;
}

const lookupAppPlayerIdOnce = cache(lookupAppPlayerId);

export async function getAppPlayerId(): Promise<string | null> {
  const userId = await getAppUserId();
  return userId ? lookupAppPlayerIdOnce(userId) : null;
}

export type NavUser = {
  claims: AuthIdentity;
  avatarUrl: string | null;
  organizations: UserOrganization[];
  deletionCancelled: boolean;
};

const getUserOrganizations = cache(
  async (userId: string): Promise<UserOrganization[]> => {
    const supabase = await createClient();
    const { data } = await supabase
      .from("organization_staff")
      .select("organizations!inner(id, name, avatar_path), roles(name)")
      .eq("user_id", userId)
      .not("organizations.approved_at", "is", null)
      .is("organizations.deleted_at", null)
      .order("joined_at", { ascending: true });

    const rows = data ?? [];
    return rows.map((m) => ({
      id: m.organizations.id,
      name: m.organizations.name,
      avatar_url: avatarUrl(m.organizations.avatar_path),
      role: m.roles.name as UserOrganization["role"],
    }));
  },
);

export const getNavUser = cache(async (): Promise<NavUser | null> => {
  const claims = await getAuthClaims();
  if (!claims) return null;
  const supabase = await createClient();
  const [{ data }, { data: account }, organizations] = await Promise.all([
    supabase
      .from("players")
      .select("avatar_path")
      .eq("user_id", claims.id)
      .maybeSingle(),
    supabase
      .from("users")
      .select("deletion_cancelled_at")
      .eq("id", claims.id)
      .maybeSingle(),
    getUserOrganizations(claims.id),
  ]);
  return {
    claims,
    avatarUrl: avatarUrl(data?.avatar_path),
    organizations,
    deletionCancelled: account?.deletion_cancelled_at != null,
  };
});

export async function hasOrgPermission(
  organizationId: string,
  permissionKey: string,
): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("has_org_permission", {
    p_org_id: organizationId,
    p_permission: permissionKey,
  });
  return data === true;
}

export async function hasGlobalPermission(
  permissionKey: string,
): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("has_global_permission", {
    p_permission: permissionKey,
  });
  return data === true;
}

export async function requireOrgPermission(
  organizationId: string,
  permissionKey: string,
): Promise<void> {
  const allowed = await hasOrgPermission(organizationId, permissionKey);
  if (!allowed) {
    throw new Error("Insufficient permissions");
  }
}

export async function requireGlobalPermission(
  permissionKey: string,
): Promise<void> {
  const allowed = await hasGlobalPermission(permissionKey);
  if (!allowed) {
    throw new Error("Insufficient permissions");
  }
}
