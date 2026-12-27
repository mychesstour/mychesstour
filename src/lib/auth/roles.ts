export type Role = "owner" | "admin";

export type UserOrganization = {
  id: string;
  name: string;
  avatar_url: string | null;
  role: Role;
};

export const ROLE_CONFIG: Record<Role, { label: string; className: string }> = {
  owner: {
    label: "Owner",
    className: "bg-gold-ghost text-gold-bright border border-gold-dim",
  },
  admin: {
    label: "Admin",
    className: "bg-info-bg text-info border border-info-border",
  },
};

export function getRoleConfig(role: string) {
  return ROLE_CONFIG[role as Role] ?? ROLE_CONFIG.admin;
}
