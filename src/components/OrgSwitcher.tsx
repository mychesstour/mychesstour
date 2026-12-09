"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import Image from "next/image";
import { useState, useTransition } from "react";
import { Check, ChevronsUpDown, LogOut, Plus, Settings } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { RoleBadge } from "@/components/RoleBadge";
import {
  ROLE_CONFIG,
  type Role,
  type UserOrganization,
} from "@/lib/auth/roles";
import { useAuthStore } from "@/stores/auth-store";
import { logout } from "@/app/[locale]/auth/logout/_actions/logout";
import { cn } from "@/lib/utils";

function orgInitials(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return letters || "?";
}

function Avatar({
  square,
  imageUrl,
  initials,
  alt,
  open,
}: {
  square?: boolean;
  imageUrl: string | null;
  initials: string;
  alt: string;
  open?: boolean;
}) {
  return (
    <span
      className={cn(
        "border-border bg-bg-raised text-text-primary font-cinzel flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden border text-xs font-semibold",
        square ? "rounded" : "rounded-full",
        open && "border-gold-dim",
      )}
    >
      {imageUrl ? (
        <Image
          src={imageUrl}
          alt={alt}
          width={28}
          height={28}
          unoptimized
          className="h-full w-full object-cover"
        />
      ) : (
        initials
      )}
    </span>
  );
}

export default function OrgSwitcher() {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [, startSignOut] = useTransition();

  const user = useAuthStore((s) => s.user);
  const avatarUrl = useAuthStore((s) => s.avatarUrl);
  const organizations = useAuthStore((s) => s.organizations);
  const t = useTranslations("OrgSwitcher");
  const tNav = useTranslations("NavBar");
  const tRole = useTranslations("OrgMembers.roles");

  if (!user) return null;

  const match = pathname?.match(/^\/my\/organizations\/([^/]+)/);
  const activeOrgId =
    match && match[1] !== "applications" ? match[1] : null;
  const activeOrg: UserOrganization | null =
    organizations.find((o) => o.id === activeOrgId) ?? null;

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  const handleSignOut = () => {
    setOpen(false);
    startSignOut(() => {
      logout();
    });
  };

  const hasOrgs = organizations.length > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("switch")}
          className={cn(
            "border-border bg-bg-surface hover:border-gold-dim flex max-w-52 cursor-pointer items-center gap-2 rounded-md border px-2 py-1 transition-colors",
            open && "border-gold-dim",
          )}
        >
          {activeOrg ? (
            <Avatar
              square
              imageUrl={activeOrg.avatar_url}
              initials={orgInitials(activeOrg.name)}
              alt={activeOrg.name}
              open={open}
            />
          ) : (
            <Avatar
              imageUrl={avatarUrl}
              initials={user.initials}
              alt={user.fullName}
              open={open}
            />
          )}
          <span className="flex min-w-0 flex-col text-left leading-tight">
            <span className="font-lato text-text-primary truncate text-xs font-semibold">
              {activeOrg ? activeOrg.name : user.fullName}
            </span>
            <span className="font-lato text-text-muted truncate text-[0.625rem]">
              {activeOrg
                ? tRole(
                    activeOrg.role in ROLE_CONFIG
                      ? (activeOrg.role as Role)
                      : "member",
                  )
                : t("personal")}
            </span>
          </span>
          <ChevronsUpDown className="text-text-muted ml-auto h-3.5 w-3.5 shrink-0" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        className="bg-bg-surface border-border w-64 overflow-hidden p-0"
      >
        <Command className="bg-bg-surface">
          <CommandList className="max-h-80">
            <CommandGroup
              heading={t("account")}
              className="**:[[cmdk-group-heading]]:font-cinzel **:[[cmdk-group-heading]]:text-text-muted **:[[cmdk-group-heading]]:tracking-widest **:[[cmdk-group-heading]]:uppercase"
            >
              <CommandItem
                value="__personal_account"
                onSelect={() => go("/my")}
                className="data-[selected=true]:bg-bg-raised gap-2"
              >
                <Avatar
                  imageUrl={avatarUrl}
                  initials={user.initials}
                  alt={user.fullName}
                />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="font-lato text-text-primary truncate text-sm">
                    {user.fullName}
                  </span>
                  <span className="font-lato text-text-muted text-xs">
                    {t("personal")}
                  </span>
                </span>
                {activeOrgId === null && (
                  <Check className="text-gold-bright ml-auto h-4 w-4 shrink-0" />
                )}
              </CommandItem>
            </CommandGroup>

            <CommandGroup
              heading={tNav("organizations")}
              className="**:[[cmdk-group-heading]]:font-cinzel **:[[cmdk-group-heading]]:text-text-muted **:[[cmdk-group-heading]]:tracking-widest **:[[cmdk-group-heading]]:uppercase"
            >
              {hasOrgs ? (
                organizations.map((org) => (
                  <CommandItem
                    key={org.id}
                    value={`org-${org.id}-${org.name}`}
                    onSelect={() => go(`/my/organizations/${org.id}`)}
                    className="data-[selected=true]:bg-bg-raised gap-2"
                  >
                    <Avatar
                      square
                      imageUrl={org.avatar_url}
                      initials={orgInitials(org.name)}
                      alt={org.name}
                    />
                    <span className="font-lato text-text-primary min-w-0 flex-1 truncate text-sm">
                      {org.name}
                    </span>
                    <RoleBadge role={org.role} className="shrink-0" />
                    {org.id === activeOrgId && (
                      <Check className="text-gold-bright h-4 w-4 shrink-0" />
                    )}
                  </CommandItem>
                ))
              ) : (
                <p className="font-lato text-text-muted px-3 py-2 text-xs">
                  {tNav("noOrganizations")}
                </p>
              )}
            </CommandGroup>
          </CommandList>

          <CommandSeparator className="bg-border" />
          <div className="bg-bg-raised flex flex-col">
            <button
              type="button"
              onClick={() => go("/organizations")}
              className="border-border text-text-primary font-lato hover:text-gold-bright flex w-full cursor-pointer items-center gap-2 border-t px-3 py-2.5 text-left text-sm transition-colors"
            >
              <Plus className="h-4 w-4 shrink-0" />
              {hasOrgs ? t("create") : t("become")}
            </button>
            <button
              type="button"
              onClick={() => go("/settings")}
              className="border-border text-text-primary font-lato hover:text-gold-bright flex w-full cursor-pointer items-center gap-2 border-t px-3 py-2.5 text-left text-sm transition-colors"
            >
              <Settings className="h-4 w-4 shrink-0" />
              {tNav("settings")}
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="border-border text-danger font-lato hover:text-danger flex w-full cursor-pointer items-center gap-2 border-t px-3 py-2.5 text-left text-sm transition-colors"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              {tNav("signOut")}
            </button>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
