"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatRinggit } from "@/services/payouts/format";
import type { ChargebackRow } from "@/services/chargebacks/chargebacks";
import AdminBackLink from "@/app/admin/_components/AdminBackLink";

const STATES: Record<
  ChargebackRow["status"],
  { label: string; className: string }
> = {
  open: {
    label: "Open",
    className: "bg-danger/15 text-danger border border-danger/20",
  },
  lost: {
    label: "Lost",
    className: "bg-bg-base text-text-muted border border-border",
  },
  reversed: {
    label: "Reversed",
    className: "bg-success/15 text-success border border-success/20",
  },
};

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

function describeBooking(row: ChargebackRow): string {
  if (row.booked_cents === 0) {
    return "The amount matched no whole registrations, so nothing was booked. Correct the ledger by hand.";
  }
  if (row.kind === "prize_funding") {
    return `${formatRinggit(row.booked_cents)} came off the prize pool.`;
  }
  return `${formatRinggit(row.organizer_loss_cents)} came off the organizer's revenue. The registrations stay confirmed.`;
}

function CloseAction({ id }: { id: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function close() {
    startTransition(async () => {
      const res = await fetch(`/api/v1/admin/chargebacks/${id}/close`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error?.message ?? "Failed to close the chargeback.");
        return;
      }
      setError(null);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={close}
        disabled={isPending}
        className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim self-start rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
      >
        {isPending ? "Closing…" : "Close as lost"}
      </button>
      {error && (
        <p role="alert" className="font-lato text-danger text-xs">
          {error}
        </p>
      )}
    </div>
  );
}

function ChargebackCard({ row }: { row: ChargebackRow }) {
  const state = STATES[row.status];
  return (
    <div className="card flex flex-col gap-2 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-lato text-text-primary text-sm font-semibold">
            {row.payer_name ?? "Unknown payer"}
          </h3>
          <p className="font-lato text-text-muted mt-0.5 text-xs">
            <Link
              href={`/admin/tournaments/${row.tournament_id}`}
              className="hover:text-text-primary underline"
            >
              {row.tournament_name}
            </Link>
            {" · "}
            {row.organization_name}
            {" · "}
            {row.kind === "prize_funding" ? "Prize funding" : "Registration"}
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
      <p className="font-lato text-text-secondary text-xs">
        {describeBooking(row)}
      </p>
      {row.shortfall_cents > 0 && (
        <p className="font-lato text-danger text-xs">
          {row.kind === "prize_funding"
            ? `The pool has paid out ${formatRinggit(row.shortfall_cents)} more than it still holds.`
            : `The organizer has been paid ${formatRinggit(row.shortfall_cents)} more than the tournament now earned, and owes it back.`}
        </p>
      )}
      <dl className="font-lato text-text-muted grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {row.player_names.length > 0 && (
          <>
            <dt>Players</dt>
            <dd>{row.player_names.join(", ")}</dd>
          </>
        )}
        {row.payment_method && (
          <>
            <dt>Paid with</dt>
            <dd>{row.payment_method}</dd>
          </>
        )}
        <dt>Opened</dt>
        <dd>{formatInstant(row.opened_at)}</dd>
        {row.resolved_at && (
          <>
            <dt>Resolved</dt>
            <dd>{formatInstant(row.resolved_at)}</dd>
          </>
        )}
      </dl>
      {row.status === "open" && <CloseAction id={row.id} />}
    </div>
  );
}

export default function ChargebacksClient({
  chargebacks,
}: {
  chargebacks: ChargebackRow[];
}) {
  const open = chargebacks.filter((c) => c.status === "open");
  const resolved = chargebacks.filter((c) => c.status !== "open");

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <AdminBackLink />
      <div className="mb-6">
        <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
          Chargebacks
        </h1>
        <p className="font-lato text-text-muted mt-1 text-sm">
          Payments a payer disputed with their card issuer or e-wallet, which
          CHIP took back. An open chargeback on a registration holds the
          tournament&apos;s payouts. Send CHIP your evidence before its
          deadline. If CHIP reverses the chargeback, it closes here on its own;
          if the dispute is lost, close it as lost.
        </p>
      </div>

      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        Open
      </h2>
      {open.length === 0 ? (
        <p className="font-lato text-text-muted mb-8 text-sm">
          No open chargebacks.
        </p>
      ) : (
        <div className="mb-8 flex flex-col gap-3">
          {open.map((c) => (
            <ChargebackCard key={c.id} row={c} />
          ))}
        </div>
      )}

      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        Resolved
      </h2>
      {resolved.length === 0 ? (
        <p className="font-lato text-text-muted text-sm">
          No resolved chargebacks.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {resolved.map((c) => (
            <ChargebackCard key={c.id} row={c} />
          ))}
        </div>
      )}
    </div>
  );
}
