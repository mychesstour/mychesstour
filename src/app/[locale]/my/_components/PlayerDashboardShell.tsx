"use client";

import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import { Trophy, User, Users, Settings, Building2 } from "lucide-react";
import { cn } from "@/lib/utils";

const DEPENDENTS_PATH = "/settings/dependents";

function isDependentsPath(p: string) {
  return p === DEPENDENTS_PATH || p.startsWith(`${DEPENDENTS_PATH}/`);
}

// The personal-account dashboard chrome: a left sidebar (My Tournaments /
// Profile / Dependents / Settings, plus the "Become an Organizer" affordance)
// wrapping the section content. The pages under /my, /settings and the owner's
// /profile render their existing view inside this shell so the personal
// surfaces read as one dashboard with tabs.
const NAV = [
  {
    href: "/my",
    label: "myTournaments",
    icon: Trophy,
    isActive: (p: string) => p === "/my",
  },
  {
    href: "/profile",
    label: "profile",
    icon: User,
    isActive: (p: string) => p === "/profile",
  },
  {
    href: DEPENDENTS_PATH,
    label: "dependents",
    icon: Users,
    isActive: isDependentsPath,
  },
  {
    href: "/settings",
    label: "settings",
    icon: Settings,
    isActive: (p: string) =>
      (p === "/settings" || p.startsWith("/settings/")) && !isDependentsPath(p),
  },
] as const;

export default function PlayerDashboardShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const tNav = useTranslations("NavBar");
  const t = useTranslations("PlayerDashboard");

  return (
    <div className="mx-auto flex max-w-300 gap-0 sm:px-6">
      <aside className="border-border hidden w-56 shrink-0 border-r py-6 sm:block">
        <nav className="flex flex-col gap-1" aria-label={t("nav")}>
          {NAV.map(({ href, label, icon: Icon, isActive }) => {
            const active = isActive(pathname);
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  "font-lato flex items-center gap-3 px-4 py-2.5 text-sm transition-colors",
                  active
                    ? "text-gold-bright bg-gold-ghost border-gold-bright border-r-2 font-semibold"
                    : "text-text-secondary hover:text-text-primary hover:bg-bg-raised",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {label === "profile" ? t("profile") : tNav(label)}
              </Link>
            );
          })}

          <div className="border-border my-2 border-t" />

          <Link
            href="/organizations"
            className="text-gold-bright font-lato hover:bg-bg-raised flex items-center gap-3 px-4 py-2.5 text-sm font-semibold transition-colors"
          >
            <Building2 className="h-4 w-4 shrink-0" />
            {tNav("becomeOrganizer")}
          </Link>
        </nav>
      </aside>

      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
}
