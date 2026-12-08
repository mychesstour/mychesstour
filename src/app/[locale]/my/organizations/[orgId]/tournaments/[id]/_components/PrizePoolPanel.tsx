"use client";

import { useEffect, useState } from "react";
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

const FUNDING_STATUS: Record<
  Funding["status"],
  { label: string; className: string }
> = {
  pending: { label: "Awaiting payment", className: "text-warning" },
  paid: { label: "Paid", className: "text-success" },
  failed: { label: "Failed", className: "text-danger" },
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
  | { error: string };

async function fetchPanel(base: string): Promise<PanelData> {
  try {
    const fRes = await fetch(`${base}/prize-funding`, { cache: "no-store" });
    const fJson = await readJson(fRes);
    if (!fRes.ok) {
      return {
        error: fJson?.error?.message ?? "Couldn't load the prize pool.",
      };
    }
    return {
      pool: fJson.data.pool,
      status: fJson.data.status,
      fundings: fJson.data.fundings,
      missingContacts: fJson.data.missing_contacts ?? [],
    };
  } catch {
    return { error: "A network error occurred while loading the prize pool." };
  }
}

export default function PrizePoolPanel({
  orgId,
  tournamentId,
}: {
  orgId: string;
  tournamentId: string;
}) {
  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;
  const [pool, setPool] = useState<PrizePoolPosition | null>(null);
  const [status, setStatus] = useState<string>("");
  const [fundings, setFundings] = useState<Funding[]>([]);
  const [missingContacts, setMissingContacts] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Bumped after a successful write, to re-read the pool.
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    fetchPanel(base).then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setLoadError(result.error);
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
          text: json?.error?.message ?? "Couldn't send the links.",
        });
        return;
      }
      setRetryMessage({
        ok: true,
        text:
          json.data.linked > 0
            ? `Sent ${json.data.linked} payment link${json.data.linked === 1 ? "" : "s"}.`
            : "Nothing outstanding to send.",
      });
      reload();
    } catch {
      setRetryMessage({
        ok: false,
        text: "A network error occurred. Please try again.",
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
          Prize Pool
        </h2>
        <p className="font-lato text-danger text-sm">{loadError}</p>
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
        Prize Pool
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        MY Chess Tour holds this tournament&apos;s prize money apart from your
        entry-fee revenue and pays the winners.{" "}
        {pending
          ? `Each sponsor has been emailed a payment link for their share. The tournament stays hidden from players until the full pool is paid in: ${formatRinggit(unfunded)} still to come.`
          : pool.fully_funded
            ? "The pool is fully funded, so the tournament is listed and registration is open."
            : `The prizes were raised, so registration is paused until the top-up is paid: ${formatRinggit(unfunded)} still to come.`}{" "}
        Anything not awarded is returned to the funders.
      </p>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Declared" value={formatRinggit(pool.declared_cents)} />
        <Stat label="Funded" value={formatRinggit(pool.funded_cents)} />
        <Stat
          label="Paid to winners"
          value={formatRinggit(pool.paid_out_cents)}
        />
        <Stat label="Uncommitted" value={formatRinggit(pool.available_cents)} />
      </div>

      {/* Funding */}
      <div className="card mb-4 flex flex-col gap-3 px-5 py-4">
        <h3 className="font-cinzel text-text-primary text-sm font-bold tracking-wide">
          Sponsors
        </h3>
        {missingContacts.length > 0 && (
          <p className="font-lato text-warning text-xs">
            No email address for {missingContacts.join(", ")}, so no payment
            link has been sent. Add it under Edit Tournament, Prizes, and the
            link goes out when you save.
          </p>
        )}
        {shown.length === 0 && missingContacts.length === 0 && (
          <p className="font-lato text-text-muted text-xs">
            Payment links are sent to the sponsors when the tournament is
            published.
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
                  {f.funder_name} · {formatRinggit(f.amount_cents)}
                  <span className="text-text-muted block text-xs">
                    {f.funder_email}
                  </span>
                </span>
                <span
                  className={`${FUNDING_STATUS[f.status].className} flex items-center gap-2 text-xs`}
                >
                  {f.status === "pending" && !f.checkout_url
                    ? "Link not sent yet"
                    : FUNDING_STATUS[f.status].label}
                  {f.status === "pending" && f.checkout_url && (
                    <button
                      type="button"
                      className="text-accent cursor-pointer underline"
                      onClick={() => copyLink(f)}
                    >
                      {copiedId === f.id ? "Copied" : "Copy link"}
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
            {retryBusy ? "Sending…" : "Retry sending links"}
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
