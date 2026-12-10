"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatRinggit } from "@/services/payouts/format";
import { REFUND_STUCK_AFTER_MINUTES } from "@/lib/refunds/stuck-after";
import type { PrizeReturnRow } from "@/services/prizes/returns";
import AdminBackLink from "@/app/admin/_components/AdminBackLink";

type ReturnState =
  | "queued"
  | "with_chip"
  | "failed"
  | "no_purchase"
  | "returned"
  | "recorded";

const STATES: Record<
  ReturnState,
  { label: string; detail: string; className: string }
> = {
  queued: {
    label: "Queued",
    detail: "Waiting for the refund sweep, which runs every few minutes.",
    className: "bg-warning/15 text-warning border border-warning/20",
  },
  with_chip: {
    label: "With CHIP",
    detail: "Sent to CHIP. It clears when CHIP confirms the refund.",
    className: "bg-warning/15 text-warning border border-warning/20",
  },
  failed: {
    label: "Failed",
    detail:
      "CHIP refused the refund. Retry it, or return the money another way (a CHIP Send or bank transfer) and record it.",
    className: "bg-danger/15 text-danger border border-danger/20",
  },
  no_purchase: {
    label: "No CHIP purchase",
    detail:
      "There is no CHIP purchase to refund. Return the money another way and record it.",
    className: "bg-danger/15 text-danger border border-danger/20",
  },
  returned: {
    label: "Returned",
    detail: "Refunded through CHIP. The funder has been emailed.",
    className: "bg-success/15 text-success border border-success/20",
  },
  recorded: {
    label: "Recorded by hand",
    detail: "Returned outside the app and recorded by an admin.",
    className: "bg-success/15 text-success border border-success/20",
  },
};

const OUTCOMES: Record<string, { ok: boolean; message: string }> = {
  returned: { ok: true, message: "Returned. The funder has been emailed." },
  reconciled: {
    ok: true,
    message:
      "CHIP had already refunded this share. It is now recorded and the funder has been emailed.",
  },
  processing: { ok: true, message: "CHIP is processing the refund." },
  settled: { ok: true, message: "Already returned. Nothing to do." },
  in_flight: {
    ok: false,
    message: `Sent to CHIP in the last ${REFUND_STUCK_AFTER_MINUTES} minutes. Give it time before retrying.`,
  },
  failed: {
    ok: false,
    message:
      "CHIP refused the refund. Check the purchase in the CHIP dashboard.",
  },
  error: {
    ok: false,
    message: `The retry didn't go through. It is safe to try again in ${REFUND_STUCK_AFTER_MINUTES} minutes.`,
  },
  needs_attention: {
    ok: false,
    message:
      "CHIP's refunded total for this purchase doesn't match ours. Resolve it in the CHIP dashboard.",
  },
  no_purchase: {
    ok: false,
    message:
      "There is no CHIP purchase to refund. Record a return made another way.",
  },
};

function stateOf(r: PrizeReturnRow): ReturnState {
  if (r.processed_at) return r.manual_reference ? "recorded" : "returned";
  if (!r.chip_purchase_id) return "no_purchase";
  if (
    r.failed_at &&
    (!r.last_fired_at || Date.parse(r.failed_at) >= Date.parse(r.last_fired_at))
  ) {
    return "failed";
  }
  return r.last_fired_at ? "with_chip" : "queued";
}

function formatInstant(iso: string): string {
  return `${new Date(iso).toLocaleString("en-MY", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kuala_Lumpur",
  })} MYT`;
}

function OpenReturnActions({ row }: { row: PrizeReturnRow }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [reference, setReference] = useState("");
  const [recording, setRecording] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );

  function retry() {
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/admin/prize-returns/${row.return_id}/refire`,
        { method: "POST" },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({
          ok: false,
          message: json.error?.message ?? "Failed to retry the return.",
        });
        return;
      }
      setResult(OUTCOMES[json.data?.outcome] ?? { ok: true, message: "Done." });
      router.refresh();
    });
  }

  function record() {
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/admin/prize-returns/${row.return_id}/record`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reference }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({
          ok: false,
          message: json.error?.message ?? "Failed to record the return.",
        });
        return;
      }
      setResult({
        ok: true,
        message: "Recorded. The funder has been emailed.",
      });
      setRecording(false);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {row.chip_purchase_id && (
          <button
            type="button"
            onClick={retry}
            disabled={isPending}
            className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {isPending && !recording ? "Retrying…" : "Retry return"}
          </button>
        )}
        <button
          type="button"
          onClick={() => setRecording((v) => !v)}
          disabled={isPending}
          className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
        >
          Record a return made another way
        </button>
      </div>
      {recording && (
        <div className="flex flex-col gap-2">
          <label
            className="font-lato text-text-secondary text-xs"
            htmlFor={`ref-${row.return_id}`}
          >
            Transfer reference (CHIP Send instruction, bank reference)
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={`ref-${row.return_id}`}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              maxLength={200}
              className="font-lato bg-bg-base border-border text-text-primary min-w-0 flex-1 rounded-md border px-3 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={record}
              disabled={isPending || !reference.trim()}
              className="font-lato bg-gold-bright text-bg-base rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              {isPending ? "Recording…" : "Record"}
            </button>
          </div>
        </div>
      )}
      {result && (
        <p
          role={result.ok ? "status" : "alert"}
          className={`font-lato text-xs ${result.ok ? "text-success" : "text-danger"}`}
        >
          {result.message}
        </p>
      )}
    </div>
  );
}

function ReturnCard({ row }: { row: PrizeReturnRow }) {
  const state = STATES[stateOf(row)];
  return (
    <div className="card flex flex-col gap-2 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-lato text-text-primary text-sm font-semibold">
            {row.funder_name}
          </h3>
          <p className="font-lato text-text-muted mt-0.5 text-xs break-all">
            {row.funder_email}
          </p>
          <p className="font-lato text-text-muted mt-0.5 text-xs">
            <Link
              href={`/admin/tournaments/${row.tournament_id}`}
              className="hover:text-text-primary underline"
            >
              {row.tournament_name}
            </Link>
            {" · "}
            {row.reason === "tournament_cancelled"
              ? "Tournament cancelled"
              : "Not awarded"}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-cinzel text-text-primary text-sm font-bold whitespace-nowrap">
            {formatRinggit(row.amount_cents)}
          </span>
          <span
            className={`font-cinzel rounded-md px-2.5 py-1 text-xs font-bold tracking-widest whitespace-nowrap uppercase ${state.className}`}
          >
            {state.label}
          </span>
        </div>
      </div>
      <p className="font-lato text-text-secondary text-xs">{state.detail}</p>
      <dl className="font-lato text-text-muted grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt>Queued</dt>
        <dd>{formatInstant(row.queued_at)}</dd>
        {row.last_fired_at && (
          <>
            <dt>Last sent</dt>
            <dd>{formatInstant(row.last_fired_at)}</dd>
          </>
        )}
        {row.failed_at && (
          <>
            <dt>First failed</dt>
            <dd>{formatInstant(row.failed_at)}</dd>
          </>
        )}
        {row.processed_at && (
          <>
            <dt>Returned</dt>
            <dd>{formatInstant(row.processed_at)}</dd>
          </>
        )}
        {row.manual_reference && (
          <>
            <dt>Reference</dt>
            <dd className="break-all">{row.manual_reference}</dd>
          </>
        )}
        {row.chip_purchase_id && (
          <>
            <dt>CHIP purchase</dt>
            <dd className="break-all">{row.chip_purchase_id}</dd>
          </>
        )}
      </dl>
      {row.fire_due && <OpenReturnActions row={row} />}
    </div>
  );
}

export default function PrizeReturnsClient({
  returns,
}: {
  returns: PrizeReturnRow[];
}) {
  const open = returns.filter((r) => !r.processed_at);
  const done = returns.filter((r) => r.processed_at);
  const owed = open.reduce((sum, r) => sum + r.amount_cents, 0);

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <AdminBackLink />
      <div className="mb-6">
        <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
          Prize returns
        </h1>
        <p className="font-lato text-text-muted mt-1 text-sm">
          Prize pool money going back to the funders: the whole pool when a
          tournament is cancelled, and whatever isn&apos;t awarded after it.
          Each funder&apos;s share is refunded to the purchase they paid with.
          Retrying checks the purchase at CHIP first, so a funder is never
          refunded twice.
        </p>
      </div>

      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        Still owed
      </h2>
      {open.length === 0 ? (
        <p className="font-lato text-text-muted mb-8 text-sm">
          Nothing is owed to a funder.
        </p>
      ) : (
        <>
          <p className="font-lato text-text-secondary mb-3 text-sm">
            {open.length} {open.length === 1 ? "return" : "returns"} ·{" "}
            {formatRinggit(owed)} owed
          </p>
          <div className="mb-8 flex flex-col gap-3">
            {open.map((r) => (
              <ReturnCard key={r.return_id} row={r} />
            ))}
          </div>
        </>
      )}

      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        Returned in the last 30 days
      </h2>
      {done.length === 0 ? (
        <p className="font-lato text-text-muted text-sm">
          No returns in the last 30 days.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {done.map((r) => (
            <ReturnCard key={r.return_id} row={r} />
          ))}
        </div>
      )}
    </div>
  );
}
