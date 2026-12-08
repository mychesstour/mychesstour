"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useSearchParams } from "next/navigation";
import { useCallback, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

type Tab = "details" | "starting-rank" | "winners";

interface Props {
  tournamentDetailsContent: ReactNode;
  startingRankContent: ReactNode;
  winnersContent?: ReactNode;
}

const ALL_TABS = [
  { key: "details", label: "tabDetails" },
  { key: "starting-rank", label: "tabStartingRank" },
  { key: "winners", label: "tabWinners" },
] as const satisfies ReadonlyArray<{ key: Tab; label: string }>;

export default function TournamentTabs({
  tournamentDetailsContent,
  startingRankContent,
  winnersContent,
}: Props) {
  const t = useTranslations("TournamentDetail");
  const TABS = winnersContent
    ? ALL_TABS
    : ALL_TABS.filter((tab) => tab.key !== "winners");
  const content: Record<Tab, ReactNode> = {
    details: tournamentDetailsContent,
    "starting-rank": startingRankContent,
    winners: winnersContent,
  };
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  const tabParam = searchParams.get("tab");
  const activeTab: Tab =
    TABS.find((tab) => tab.key === tabParam)?.key ?? "details";

  const setTab = useCallback(
    (tab: Tab) => {
      const params = new URLSearchParams(searchParams.toString());
      if (tab === "details") {
        params.delete("tab");
      } else {
        params.set("tab", tab);
      }
      const query = params.toString();
      router.replace(`${pathname}${query ? `?${query}` : ""}`, {
        scroll: false,
      });
    },
    [router, pathname, searchParams],
  );

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const index = TABS.findIndex((tab) => tab.key === activeTab);
    let next: number;
    if (e.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (e.key === "ArrowLeft")
      next = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    else return;
    e.preventDefault();
    const key = TABS[next].key;
    tabRefs.current[key]?.focus();
    setTab(key);
  }

  return (
    <div>
      <div
        role="tablist"
        aria-label={t("tabs")}
        className="border-border mb-6 flex border-b"
      >
        {TABS.map(({ key, label }) => {
          const selected = activeTab === key;
          return (
            <button
              key={key}
              ref={(el) => {
                tabRefs.current[key] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${key}`}
              aria-selected={selected}
              aria-controls={selected ? `tabpanel-${key}` : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(key)}
              onKeyDown={handleKeyDown}
              className={`font-lato cursor-pointer border-b-2 bg-transparent px-4 py-2.5 text-sm font-medium transition-colors duration-150 ${
                selected
                  ? "text-text-primary border-gold-bright"
                  : "text-text-muted hover:text-text-secondary border-transparent"
              }`}
            >
              {t(label)}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`tabpanel-${activeTab}`}
        aria-labelledby={`tab-${activeTab}`}
      >
        {content[activeTab]}
      </div>
    </div>
  );
}
