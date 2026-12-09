"use client";

import { Link, usePathname } from "@/i18n/navigation";
import Image from "next/image";
import { useState, useEffect, useRef, useTransition } from "react";
import { useTranslations } from "next-intl";
import { closeDrawer, getIsDrawerOpen, openDrawer } from "./nav-bar-state";
import { useAuthStore } from "@/stores/auth-store";
import { logout } from "@/app/[locale]/auth/logout/_actions/logout";
import { ThemeToggle } from "./ThemeToggle";
import { LanguageSwitcher } from "./LanguageSwitcher";
import OrgSwitcher from "./OrgSwitcher";
import { RoleBadge } from "@/components/RoleBadge";
import { MenuIcon, CloseIcon } from "@/app/components/Icons";

const NAV_LINKS = [
  { href: "/organizations", labelKey: "becomeOrganizer", ghost: true },
] as const;

export default function NavBar() {
  const t = useTranslations("NavBar");
  const pathname = usePathname();
  const [drawerState, setDrawerState] = useState(() =>
    closeDrawer(openDrawer(pathname ?? "")),
  );
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerOpen = getIsDrawerOpen(drawerState, pathname ?? "");

  const authUser = useAuthStore((s) => s.user);
  const organizations = useAuthStore((s) => s.organizations);
  const [, startSignOut] = useTransition();

  function handleSignOut() {
    startSignOut(() => {
      logout();
    });
  }

  useEffect(() => {
    document.body.style.overflow = drawerOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [drawerOpen]);

  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    if (drawerOpen) {
      el.removeAttribute("inert");
    } else {
      el.setAttribute("inert", "");
    }
  }, [drawerOpen]);

  return (
    <>
      <nav className="bg-bg-sunken border-border sticky top-0 z-50 border-b">
        <div className="mx-auto flex h-16 max-w-300 items-center justify-between px-10">
          <Link href="/" className="flex shrink-0 items-center">
            <Image
              src="/mct-logo-horizontal-light.svg"
              alt="MY Chess Tour"
              width={419}
              height={160}
              priority
              className="h-11 w-auto dark:hidden"
            />
            <Image
              src="/mct-logo-horizontal-dark.svg"
              alt="MY Chess Tour"
              width={419}
              height={160}
              priority
              className="hidden h-11 w-auto dark:block"
            />
          </Link>

          <div className="hidden items-center gap-2 sm:flex">
            {NAV_LINKS.map(({ href, labelKey, ghost }) => (
              <Link
                key={href}
                href={href}
                className={
                  ghost
                    ? "nav-link-organizer"
                    : `nav-link ${pathname === href ? "nav-link--active" : ""}`
                }
              >
                {t(labelKey)}
              </Link>
            ))}

            <LanguageSwitcher variant="compact" />
            <ThemeToggle />

            {authUser ? (
              <OrgSwitcher />
            ) : (
              <>
                <Link href="/auth/login" className="nav-btn-login">
                  {t("login")}
                </Link>
                <Link href="/auth/signup" className="nav-btn-signup">
                  {t("signUp")}
                </Link>
              </>
            )}
          </div>

          <button
            className="text-text-secondary flex cursor-pointer items-center border-0 bg-transparent p-2 sm:hidden"
            onClick={() => setDrawerState(openDrawer(pathname ?? ""))}
            aria-label={t("openMenu")}
            aria-expanded={drawerOpen}
            aria-controls="nav-drawer"
          >
            <MenuIcon />
          </button>
        </div>
      </nav>

      <div
        className={
          drawerOpen ? "nav-backdrop nav-backdrop--open" : "nav-backdrop"
        }
        onClick={() => setDrawerState((current) => closeDrawer(current))}
      />

      <div
        id="nav-drawer"
        ref={drawerRef}
        className={drawerOpen ? "nav-drawer nav-drawer--open" : "nav-drawer"}
        aria-modal={drawerOpen ? "true" : undefined}
        role="dialog"
        aria-label={t("menu")}
      >
        <div className="mb-8 flex justify-end">
          <button
            onClick={() => setDrawerState((current) => closeDrawer(current))}
            aria-label={t("closeMenu")}
            className="text-text-secondary cursor-pointer border-0 bg-transparent p-2"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mb-4 flex items-center gap-3 px-1">
          <ThemeToggle />
          <span className="text-text-muted) font-lato text-sm tracking-widest uppercase">
            {t("theme")}
          </span>
        </div>

        <LanguageSwitcher className="mb-4 px-1" />

        <div className="flex flex-col gap-1">
          {NAV_LINKS.map(({ href, labelKey }) => (
            <Link
              key={href}
              href={href}
              onClick={() => setDrawerState((current) => closeDrawer(current))}
              className={`nav-drawer-link ${pathname === href ? "nav-drawer-link--active" : ""}`}
            >
              {t(labelKey)}
            </Link>
          ))}

          {authUser ? (
            <>
              <Link
                href="/profile"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
                className={`nav-drawer-link ${pathname === "/profile" ? "nav-drawer-link--active" : ""}`}
              >
                {t("myProfile")}
              </Link>
              <Link
                href="/my"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
                className={`nav-drawer-link ${pathname === "/my" ? "nav-drawer-link--active" : ""}`}
              >
                {t("myTournaments")}
              </Link>
              <Link
                href="/settings/dependents"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
                className={`nav-drawer-link ${pathname === "/settings/dependents" ? "nav-drawer-link--active" : ""}`}
              >
                {t("dependents")}
              </Link>

              <p className="font-cinzel text-text-muted mt-2 px-1 text-xs font-bold tracking-widest uppercase">
                {t("organizations")}
              </p>
              {organizations.length === 0 ? (
                <p className="font-lato text-text-muted px-1 text-sm">
                  {t("noOrganizations")}
                </p>
              ) : (
                organizations.map((org) => {
                  const href = `/my/organizations/${org.id}`;
                  return (
                    <Link
                      key={org.id}
                      href={href}
                      onClick={() =>
                        setDrawerState((current) => closeDrawer(current))
                      }
                      className={`nav-drawer-link flex items-center gap-2 ${pathname?.startsWith(href) ? "nav-drawer-link--active" : ""}`}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {org.name}
                      </span>
                      <RoleBadge role={org.role} className="shrink-0" />
                    </Link>
                  );
                })
              )}
              <Link
                href="/organizations"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
                className="nav-drawer-link"
              >
                {organizations.length === 0
                  ? t("becomeOrganizerDrawer")
                  : t("createOrganization")}
              </Link>

              <Link
                href="/settings"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
                className={`nav-drawer-link ${pathname === "/settings" ? "nav-drawer-link--active" : ""}`}
              >
                {t("settings")}
              </Link>
              <button
                type="button"
                className="nav-drawer-btn-login mt-4"
                onClick={() => {
                  setDrawerState((current) => closeDrawer(current));
                  handleSignOut();
                }}
              >
                {t("signOut")}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/auth/login"
                className="nav-drawer-btn-login"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
              >
                {t("login")}
              </Link>
              <Link
                href="/auth/signup"
                className="nav-drawer-btn-signup"
                onClick={() =>
                  setDrawerState((current) => closeDrawer(current))
                }
              >
                {t("signUp")}
              </Link>
            </>
          )}
        </div>
      </div>
    </>
  );
}
