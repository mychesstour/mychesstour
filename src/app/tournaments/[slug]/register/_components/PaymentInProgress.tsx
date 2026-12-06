"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatRmExact, toTitleCase } from "@/app/tournaments/utils";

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

function money(cents: number): string {
  return cents === 0 ? "Free" : formatRmExact(cents);
}

export default function PaymentInProgress({
  tournamentSlug,
  lines,
  totalCents,
  checkoutUrl,
  unlockAt,
}: Props) {
  const router = useRouter();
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
        <h1 className="confirm-title">Payment in Progress</h1>
        <p className="confirm-body">
          {several
            ? "You have a payment in progress for these players. Continue with your existing payment link to confirm their spots."
            : "You have a payment in progress for this tournament. Continue with your existing payment link to confirm your spot."}
        </p>
        <div className="session-info mt-2 text-left">
          {several ? (
            lines.map((line, i) => (
              <div key={`${line.name}-${i}`} className="session-row">
                <span className="session-key">
                  {line.name ?? "Player"} · {toTitleCase(line.feeTier)}
                </span>
                <span className="session-val">{money(line.grossCents)}</span>
              </div>
            ))
          ) : (
            <div className="session-row">
              <span className="session-key">Fee Tier</span>
              <span className="session-val">
                {toTitleCase(lines[0]?.feeTier ?? "standard")}
              </span>
            </div>
          )}
          <div className="session-row">
            <span className="session-key">Total</span>
            <span className="session-val">{money(totalCents)}</span>
          </div>
          <div className="session-row">
            <span className="session-key">
              {several ? "Locked for" : "Tier locked for"}
            </span>
            <span className="session-val font-mono">
              {formatCountdown(left)}
            </span>
          </div>
        </div>
        <p className="confirm-body mt-2 text-xs">
          {several
            ? "To change who's playing or their fees, let this payment window expire — the page will refresh when the timer ends."
            : "To choose a different fee tier, let this payment window expire — the page will refresh when the timer ends."}
        </p>
        <a
          href={checkoutUrl}
          className="btn-primary mt-2 rounded-md text-center"
          aria-describedby="payment-in-progress-chip"
        >
          Continue Payment
        </a>
        <p id="payment-in-progress-chip" className="confirm-body mt-2 text-xs">
          This opens CHIP, our payment provider. You&apos;ll come back here once
          you&apos;ve paid.
        </p>
        <Link
          href={`/tournaments/${tournamentSlug}`}
          className="btn-secondary mt-4 rounded-md text-center"
        >
          Back to Tournament
        </Link>
      </div>
    </div>
  );
}
