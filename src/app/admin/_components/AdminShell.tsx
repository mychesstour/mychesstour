"use client";

import DashboardShell from "@/components/DashboardShell";
import { ADMIN_HOME, ADMIN_NAV } from "./admin-nav";

const MENU = {
  label: "Admin",
  home: { href: ADMIN_HOME.href, label: "MY Chess Tour admin" },
  groups: ADMIN_NAV,
};

export default function AdminShell({
  children,
}: {
  children: React.ReactNode;
}) {
  return <DashboardShell menu={MENU}>{children}</DashboardShell>;
}
