"use client";

import Image from "next/image";
import { useTranslations } from "next-intl";
import { ArrowLeft, type LucideIcon } from "lucide-react";
import OrgSwitcher from "@/components/OrgSwitcher";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Link, usePathname } from "@/i18n/navigation";

export interface DashboardLink {
  href: string;
  label: string;
  icon: LucideIcon;
}

export interface DashboardLinkGroup {
  label?: string;
  links: DashboardLink[];
}

interface DashboardMenu {
  label: string;
  home: { href: string; label: string };
  groups: DashboardLinkGroup[];
}

const isWithin = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

function currentLink(
  groups: DashboardLinkGroup[],
  pathname: string,
): DashboardLink | null {
  return groups
    .flatMap((group) => group.links)
    .filter(({ href }) => isWithin(pathname, href))
    .reduce<DashboardLink | null>(
      (closest, link) =>
        closest && closest.href.length >= link.href.length ? closest : link,
      null,
    );
}

function MenuLink({
  link: { href, label, icon: Icon },
  current = false,
}: {
  link: DashboardLink;
  current?: boolean;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={current}>
        <Link
          href={href}
          onClick={() => setOpenMobile(false)}
          aria-current={current ? "page" : undefined}
        >
          <Icon aria-hidden="true" />
          <span>{label}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function DashboardSidebar({
  menu: { label, home, groups },
  current,
}: {
  menu: DashboardMenu;
  current: DashboardLink | null;
}) {
  const t = useTranslations("DashboardShell");
  const { setOpenMobile } = useSidebar();

  return (
    <Sidebar
      label={label}
      description={t("menuDescription")}
      closeLabel={t("closeMenu")}
    >
      <SidebarHeader>
        <Link
          href={home.href}
          onClick={() => setOpenMobile(false)}
          className="flex items-center p-2"
        >
          <Image
            src="/mct-logo-horizontal-light.svg"
            alt={home.label}
            width={419}
            height={160}
            priority
            className="h-10 w-auto dark:hidden"
          />
          <Image
            src="/mct-logo-horizontal-dark.svg"
            alt={home.label}
            width={419}
            height={160}
            priority
            className="hidden h-10 w-auto dark:block"
          />
        </Link>
      </SidebarHeader>

      <SidebarContent aria-label={label}>
        {groups.map((group) => (
          <SidebarGroup key={group.links[0].href}>
            {group.label && (
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            )}
            <SidebarMenu>
              {group.links.map((link) => (
                <MenuLink
                  key={link.href}
                  link={link}
                  current={link === current}
                />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <MenuLink
            link={{ href: "/", label: t("backToSite"), icon: ArrowLeft }}
          />
        </SidebarMenu>
        <OrgSwitcher />
      </SidebarFooter>
    </Sidebar>
  );
}

export default function DashboardShell({
  menu,
  actions,
  children,
}: {
  menu: DashboardMenu;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = useTranslations("DashboardShell");
  const current = currentLink(menu.groups, usePathname() ?? "");

  return (
    <SidebarProvider data-no-footer>
      <DashboardSidebar menu={menu} current={current} />
      <SidebarInset>
        <header className="border-border bg-background sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b px-4 md:rounded-t-xl lg:px-6">
          <SidebarTrigger className="-ml-1" label={t("toggleMenu")} />
          <div aria-hidden="true" className="bg-border mx-2 h-4 w-px" />
          <p className="text-foreground truncate text-sm font-medium">
            {current?.label ?? menu.label}
          </p>
          <div className="ml-auto flex items-center gap-3">
            {actions}
            <ThemeToggle className="h-8 w-8" />
          </div>
        </header>
        <div className="flex-1 pb-16">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
