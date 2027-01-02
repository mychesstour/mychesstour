import {
  Accessibility,
  Ban,
  CalendarClock,
  CircleDollarSign,
  ClipboardList,
  Landmark,
  LayoutDashboard,
  Percent,
  RotateCcw,
  ShieldAlert,
  Trophy,
  UserSearch,
  type LucideIcon,
} from "lucide-react";

export interface AdminNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const ADMIN_HOME: AdminNavItem = {
  href: "/admin/dashboard",
  label: "Dashboard",
  icon: LayoutDashboard,
};

export const ADMIN_NAV: { label: string; items: AdminNavItem[] }[] = [
  {
    label: "Platform",
    items: [
      ADMIN_HOME,
      { href: "/admin/tournaments", label: "Tournaments", icon: Trophy },
    ],
  },
  {
    label: "Reviews",
    items: [
      {
        href: "/admin/applications",
        label: "Organizer applications",
        icon: ClipboardList,
      },
      { href: "/admin/oku", label: "OKU verifications", icon: Accessibility },
      {
        href: "/admin/profile-claims",
        label: "Profile claims",
        icon: UserSearch,
      },
      { href: "/admin/cancellations", label: "Cancellations", icon: Ban },
      { href: "/admin/reschedules", label: "Reschedules", icon: CalendarClock },
    ],
  },
  {
    label: "Money",
    items: [
      { href: "/admin/payouts", label: "Payouts", icon: CircleDollarSign },
      { href: "/admin/bank-accounts", label: "Bank accounts", icon: Landmark },
      { href: "/admin/refunds", label: "Stuck refunds", icon: RotateCcw },
      { href: "/admin/chargebacks", label: "Chargebacks", icon: ShieldAlert },
      { href: "/admin/commission", label: "Commission", icon: Percent },
    ],
  },
];

export function activeAdminItem(pathname: string): AdminNavItem | null {
  return (
    ADMIN_NAV.flatMap((group) => group.items).find(
      ({ href }) => pathname === href || pathname.startsWith(`${href}/`),
    ) ?? null
  );
}
