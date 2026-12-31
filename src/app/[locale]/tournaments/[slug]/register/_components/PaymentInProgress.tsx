"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useEffect, useState } from "react";
import {
  formatRm,
  formatRmExact,
  feeTierName,
} from "@/app/[locale]/tournaments/utils";

export interface InProgressLine {
  name: string | null;
  feeTier: string;
  grossCents: number;
}

interface Props {
  tournamentSlug: string;
  lines: InProgressLine[];
  totalCents: number;
  checkoutUrl: string;
  unlockAt: string;
}

function remainingMs(unlockAt: string): number {
  return Math.max(0, new Date(unlockAt).getTime() - Date.now());
}

function formatCountdown(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function PaymentInProgress({
  tournamentSlug,
  lines,
  totalCents,
  checkoutUrl,
  unlockAt,
}: Props) {
  const router = useRouter();
  const t = useTranslations("Register.inProgress");
  const tRegister = useTranslations("Register");
  const tPending = useTranslations("Register.pending");
  const tChess = useTranslations("Chess");
  const locale = useLocale();
  const money = (cents: number) =>
    cents === 0 ? formatRm(0, locale) : formatRmExact(cents, locale);
  const tier = (feeTier: string) =>
    feeTier === "standard" ? tChess("standardFee") : feeTierName(feeTier);
  const [left, setLeft] = useState(() => remainingMs(unlockAt));
  const several = lines.length > 1;

  useEffect(() => {
    const id = setInterval(() => {
      const ms = remainingMs(unlockAt);
      setLeft(ms);
      if (ms <= 0) {
        clearInterval(id);
        router.refresh();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [unlockAt, router]);

  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <div className="confirm-icon" aria-hidden="true">
          ♟
        </div>
        <h1 className="confirm-title">{t("title")}</h1>
        <p className="confirm-body">{several ? t("several") : t("single")}</p>
        <div className="session-info mt-2 text-left">
          {several ? (
            lines.map((line, i) => (
              <div key={`${line.name}-${i}`} className="session-row">
                <span className="session-key">
                  {line.name ?? t("player")} · {tier(line.feeTier)}
                </span>
                <span className="session-val">{money(line.grossCents)}</span>
              </div>
            ))
          ) : (
            <div className="session-row">
              <span className="session-key">{tPending("feeTier")}</span>
              <span className="session-val">
                {tier(lines[0]?.feeTier ?? "standard")}
              </span>
            </div>
          )}
          <div className="session-row">
            <span className="session-key">{tRegister("total")}</span>
            <span className="session-val">{money(totalCents)}</span>
          </div>
          <div className="session-row">
            <span className="session-key">
              {several ? t("lockedFor") : t("tierLockedFor")}
            </span>
            <span className="session-val font-mono">
              {formatCountdown(left)}
            </span>
          </div>
        </div>
        <p className="confirm-body mt-2 text-xs">
          {several ? t("changeSeveral") : t("changeSingle")}
        </p>
        <a
          href={checkoutUrl}
          className="btn-primary mt-2 rounded-md text-center"
          aria-describedby="payment-in-progress-gateway"
        >
          {t("continue")}
        </a>
        <p
          id="payment-in-progress-gateway"
          className="confirm-body mt-2 text-xs"
        >
          {t("gatewayNote")}
        </p>
        <Link
          href={`/tournaments/${tournamentSlug}`}
          className="btn-secondary mt-4 rounded-md text-center"
        >
          {tRegister("backToTournament")}
        </Link>
      </div>
    </div>
  );
}
