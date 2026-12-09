import { useTranslations } from "next-intl";
import { ROLE_CONFIG, getRoleConfig, type Role } from "@/lib/auth/roles";

export function RoleBadge({
  role,
  className = "",
}: {
  role: string;
  className?: string;
}) {
  const t = useTranslations("OrgMembers.roles");
  const config = getRoleConfig(role);
  const known: Role = role in ROLE_CONFIG ? (role as Role) : "member";
  return (
    <span
      className={`font-cinzel rounded px-1.5 py-0.5 text-[0.625rem] font-bold tracking-widest uppercase ${config.className} ${className}`}
    >
      {t(known)}
    </span>
  );
}
