"use client";

import { useTranslations } from "next-intl";
import { useTheme } from "./ThemeProvider";
import { SunIcon, MoonIcon } from "@/app/components/Icons";

export function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const t = useTranslations("ThemeToggle");

  return (
    <button
      onClick={toggleTheme}
      aria-label={theme === "dark" ? t("toLight") : t("toDark")}
      className={`border-border text-text-secondary hover:border-gold-bright) hover:text-gold-bright) flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border bg-transparent transition-all duration-200 ${className}`}
    >
      {theme === "dark" ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}
