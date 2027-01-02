"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import OrgSwitcher from "@/components/OrgSwitcher";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { ADMIN_HOME, ADMIN_NAV, type AdminNavItem } from "./admin-nav";

export default function AdminSidebar({
  active,
}: {
  active: AdminNavItem | null;
}) {
  const { setOpenMobile } = useSidebar();
  const closeDrawer = () => setOpenMobile(false);

  return (
    <Sidebar label="Admin menu">
      <SidebarHeader>
        <Link
          href={ADMIN_HOME.href}
          onClick={closeDrawer}
          className="flex items-center p-2"
        >
          <Image
            src="/mct-logo-horizontal-light.svg"
            alt="MY Chess Tour admin"
            width={419}
            height={160}
            priority
            className="h-10 w-auto dark:hidden"
          />
          <Image
            src="/mct-logo-horizontal-dark.svg"
            alt="MY Chess Tour admin"
            width={419}
            height={160}
            priority
            className="hidden h-10 w-auto dark:block"
          />
        </Link>
      </SidebarHeader>

      <SidebarContent aria-label="Admin">
        {ADMIN_NAV.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarMenu>
              {group.items.map(({ href, label, icon: Icon }) => (
                <SidebarMenuItem key={href}>
                  <SidebarMenuButton asChild isActive={active?.href === href}>
                    <Link
                      href={href}
                      onClick={closeDrawer}
                      aria-current={active?.href === href ? "page" : undefined}
                    >
                      <Icon aria-hidden="true" />
                      <span>{label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild>
              <Link href="/">
                <ArrowLeft aria-hidden="true" />
                <span>Back to the site</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <OrgSwitcher />
      </SidebarFooter>
    </Sidebar>
  );
}
