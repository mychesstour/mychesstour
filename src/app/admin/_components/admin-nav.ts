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
} from "lucide-react";
import type {
  DashboardLink,
  DashboardLinkGroup,
} from "@/components/DashboardShell";

export const ADMIN_HOME: DashboardLink = {
  href: "/admin/dashboard",
  label: "Dashboard",
  icon: LayoutDashboard,
};

export const ADMIN_NAV: DashboardLinkGroup[] = [
  {
    label: "Platform",
    links: [
      ADMIN_HOME,
      { href: "/admin/tournaments", label: "Tournaments", icon: Trophy },
    ],
  },
  {
    label: "Reviews",
    links: [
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
    links: [
      { href: "/admin/payouts", label: "Payouts", icon: CircleDollarSign },
      { href: "/admin/bank-accounts", label: "Bank accounts", icon: Landmark },
      { href: "/admin/refunds", label: "Stuck refunds", icon: RotateCcw },
      { href: "/admin/chargebacks", label: "Chargebacks", icon: ShieldAlert },
      { href: "/admin/commission", label: "Commission", icon: Percent },
    ],
  },
];
