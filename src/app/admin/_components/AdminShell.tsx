"use client";

import { usePathname } from "next/navigation";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import AdminSidebar from "./AdminSidebar";
import { activeAdminItem } from "./admin-nav";

export default function AdminShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const active = activeAdminItem(usePathname() ?? "");

  return (
    <SidebarProvider>
      <AdminSidebar active={active} />
      <SidebarInset>
        <header className="border-border bg-background sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b px-4 md:rounded-t-xl lg:px-6">
          <SidebarTrigger className="-ml-1" />
          <div aria-hidden="true" className="bg-border mx-2 h-4 w-px" />
          <p className="text-foreground text-sm font-medium">
            {active?.label ?? "Admin"}
          </p>
          <ThemeToggle className="ml-auto h-8 w-8" />
        </header>
        <div className="flex-1 pb-16">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
