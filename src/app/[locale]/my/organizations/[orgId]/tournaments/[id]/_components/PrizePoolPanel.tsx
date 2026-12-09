"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { joinNames } from "@/lib/text/join-names";
import { formatRinggit } from "@/services/payouts/format";
import type { PrizePoolPosition } from "@/services/prizes/pool";

// The organizer's side of a platform-managed prize pool (#523). Funding is
// automatic: publishing emailed every sponsor a CHIP payment link for their
// share, and the tournament stays unlisted until the pool is paid in. This
// shows where each sponsor stands and retries a link that didn't go out. The
// winners are entered in the Winners section (WinnersPanel). Entry fees never
// fund any of it. Reads and writes go through the organization's prize routes,
// which enforce payout.view.

interface Funding {
  id: string;
  funder_name: string;
  funder_email: string;
  amount_cents: number;
  status: "pending" | "paid" | "failed";
  checkout_url: string | null;
  paid_at: string | null;
  /** Superseded by a newer request (the share changed) or withdrawn. */
  cancelled_at: string | null;
  created_at: string;
}

const FUNDING_STATUS_CLASS: Record<Funding["status"], string> = {
  pending: "text-warning",
  paid: "text-success",
  failed: "text-danger",
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card flex flex-col gap-1 px-4 py-3">
      <p className="font-lato text-text-muted text-xs tracking-widest uppercase">
        {label}
      </p>
      <p className="font-cinzel text-text-primary text-lg font-bold">{value}</p>
    </div>
  );
}

async function readJson(res: Response) {
  return res.json().catch(() => null);
}

type PanelData =
  | {
      pool: PrizePoolPosition;
      status: string;
      fundings: Funding[];
      missingContacts: string[];
    }
  | { error: string | null; fallback: "loadFailed" | "loadNetwork" };

async function fetchPanel(base: string): Promise<PanelData> {
  try {
    const fRes = await fetch(`${base}/prize-funding`, { cache: "no-store" });
    const fJson = await readJson(fRes);
    if (!fRes.ok) {
      return { error: fJson?.error?.message ?? null, fallback: "loadFailed" };
    }
    return {
      pool: fJson.data.pool,
      status: fJson.data.status,
      fundings: fJson.data.fundings,
      missingContacts: fJson.data.missing_contacts ?? [],
    };
  } catch {
    return { error: null, fallback: "loadNetwork" };
  }
}

export default function PrizePoolPanel({
  orgId,
  tournamentId,
}: {
  orgId: string;
  tournamentId: string;
}) {
  const t = useTranslations("OrgPrizePool");
  const locale = useLocale() as Locale;
  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;
  const [pool, setPool] = useState<PrizePoolPosition | null>(null);
  const [status, setStatus] = useState<string>("");
  const [fundings, setFundings] = useState<Funding[]>([]);
  const [missingContacts, setMissingContacts] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<{
    error: string | null;
    fallback: "loadFailed" | "loadNetwork";
  } | null>(null);

  // Bumped after a successful write, to re-read the pool.
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    fetchPanel(base).then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setLoadError(result);
        return;
      }
      setLoadError(null);
      setPool(result.pool);
      setStatus(result.status);
      setFundings(result.fundings);
      setMissingContacts(result.missingContacts);
    });
    return () => {
      cancelled = true;
    };
  }, [base, version]);

  // ---- funding ----
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryMessage, setRetryMessage] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function retryLinks() {
    setRetryMessage(null);
    setRetryBusy(true);
    try {
      const res = await fetch(`${base}/prize-funding`, { method: "POST" });
      const json = await readJson(res);
      if (!res.ok) {
        setRetryMessage({
          ok: false,
          text: json?.error?.message ?? t("sendFailed"),
        });
        return;
      }
      setRetryMessage({
        ok: true,
        text:
          json.data.linked > 0
            ? t("sent", { count: json.data.linked })
            : t("nothingToSend"),
      });
      reload();
    } catch {
      setRetryMessage({
        ok: false,
        text: t("network"),
      });
    } finally {
      setRetryBusy(false);
    }
  }

  async function copyLink(f: Funding) {
    if (!f.checkout_url) return;
    try {
      await navigator.clipboard.writeText(f.checkout_url);
      setCopiedId(f.id);
    } catch {
      // Clipboard blocked (insecure context, permissions): the sponsor was
      // emailed the link anyway.
    }
  }

  if (loadError) {
    return (
      <div className="mb-8">
        <h2 className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide">
          {t("heading")}
        </h2>
        <p className="font-lato text-danger text-sm">
          {loadError.error ?? t(loadError.fallback)}
        </p>
      </div>
    );
  }
  if (!pool) return null;

  const unfunded = Math.max(0, pool.declared_cents - pool.funded_cents);
  const pending = status === "pending_funding";
  // A superseded request is history unless it was paid anyway.
  const shown = fundings.filter((f) => !f.cancelled_at || f.status === "paid");
  const unlinked = shown.some((f) => f.status === "pending" && !f.checkout_url);

  return (
    <div className="mb-8">
      <h2 className="font-cinzel text-text-primary mb-1 text-base font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        {t("intro")}{" "}
        {pending
          ? t("pending", { amount: formatRinggit(unfunded, locale) })
          : pool.fully_funded
            ? t("funded")
            : t("topUp", { amount: formatRinggit(unfunded, locale) })}{" "}
        {t("returned")}
      </p>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label={t("declared")}
          value={formatRinggit(pool.declared_cents, locale)}
        />
        <Stat
          label={t("fundedStat")}
          value={formatRinggit(pool.funded_cents, locale)}
        />
        <Stat
          label={t("paidOut")}
          value={formatRinggit(pool.paid_out_cents, locale)}
        />
        <Stat
          label={t("uncommitted")}
          value={formatRinggit(pool.available_cents, locale)}
        />
      </div>

      {/* Funding */}
      <div className="card mb-4 flex flex-col gap-3 px-5 py-4">
        <h3 className="font-cinzel text-text-primary text-sm font-bold tracking-wide">
          {t("sponsors")}
        </h3>
        {missingContacts.length > 0 && (
          <p className="font-lato text-warning text-xs">
            {t("missing", { names: joinNames(missingContacts, locale) })}
          </p>
        )}
        {shown.length === 0 && missingContacts.length === 0 && (
          <p className="font-lato text-text-muted text-xs">
            {t("linksOnPublish")}
          </p>
        )}
        {shown.length > 0 && (
          <ul className="flex flex-col gap-2">
            {shown.map((f) => (
              <li
                key={f.id}
                className="font-lato flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span className="text-text-body">
                  {f.funder_name} · {formatRinggit(f.amount_cents, locale)}
                  <span className="text-text-muted block text-xs">
                    {f.funder_email}
                  </span>
                </span>
                <span
                  className={`${FUNDING_STATUS_CLASS[f.status]} flex items-center gap-2 text-xs`}
                >
                  {f.status === "pending" && !f.checkout_url
                    ? t("notSent")
                    : t(`status.${f.status}`)}
                  {f.status === "pending" && f.checkout_url && (
                    <button
                      type="button"
                      className="text-accent cursor-pointer underline"
                      onClick={() => copyLink(f)}
                    >
                      {copiedId === f.id ? t("copied") : t("copy")}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {unlinked && (
          <button
            type="button"
            className="btn-primary w-fit rounded-md px-4 py-2 text-xs"
            onClick={retryLinks}
            disabled={retryBusy}
          >
            {retryBusy ? t("sending") : t("retry")}
          </button>
        )}
        {retryMessage && (
          <p
            className={`font-lato text-xs ${retryMessage.ok ? "text-success" : "text-danger"}`}
          >
            {retryMessage.text}
          </p>
        )}
      </div>
    </div>
  );
}
