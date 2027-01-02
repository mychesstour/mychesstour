"use client";

import { useTranslations } from "next-intl";
import { Building2, Settings, Trophy, User, Users } from "lucide-react";
import DashboardShell from "@/components/DashboardShell";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

export default function PlayerDashboardShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = useTranslations("PlayerDashboard");
  const tNav = useTranslations("NavBar");

  return (
    <DashboardShell
      menu={{
        label: t("nav"),
        home: { href: "/", label: "MY Chess Tour" },
        groups: [
          {
            links: [
              { href: "/my", label: tNav("myTournaments"), icon: Trophy },
              { href: "/profile", label: t("profile"), icon: User },
              {
                href: "/settings/dependents",
                label: tNav("dependents"),
                icon: Users,
              },
              { href: "/settings", label: tNav("settings"), icon: Settings },
            ],
          },
          {
            links: [
              {
                href: "/organizations",
                label: tNav("becomeOrganizer"),
                icon: Building2,
              },
            ],
          },
        ],
      }}
      actions={<LanguageSwitcher variant="compact" />}
    >
      {children}
    </DashboardShell>
  );
}
