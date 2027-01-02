"use client";

import { useTranslations } from "next-intl";
import {
  CircleDollarSign,
  LayoutDashboard,
  Settings,
  Trophy,
  Users,
} from "lucide-react";
import DashboardShell from "@/components/DashboardShell";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

export default function OrgDashboardShell({
  orgId,
  canReadPayouts,
  canUpdateOrg,
  children,
}: {
  orgId: string;
  canReadPayouts: boolean;
  canUpdateOrg: boolean;
  children: React.ReactNode;
}) {
  const t = useTranslations("OrgDashboard.menu");
  const base = `/my/organizations/${orgId}`;

  return (
    <DashboardShell
      menu={{
        label: t("label"),
        home: { href: "/", label: "MY Chess Tour" },
        groups: [
          {
            links: [
              { href: base, label: t("dashboard"), icon: LayoutDashboard },
              {
                href: `${base}/tournaments`,
                label: t("tournaments"),
                icon: Trophy,
              },
              ...(canReadPayouts
                ? [
                    {
                      href: `${base}/payouts`,
                      label: t("payouts"),
                      icon: CircleDollarSign,
                    },
                  ]
                : []),
              { href: `${base}/members`, label: t("members"), icon: Users },
              ...(canUpdateOrg
                ? [
                    {
                      href: `${base}/settings`,
                      label: t("settings"),
                      icon: Settings,
                    },
                  ]
                : []),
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
