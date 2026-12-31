"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { parseRinggitToCents } from "@/lib/commission/rate";
import {
  errorAttributes,
  FORM_ERROR,
  useShowFirstError,
} from "@/lib/forms/first-error";
import { MAX_REFUND_NOTE_LENGTH } from "@/lib/refunds/part-of-fee";
import { formatRinggit } from "@/services/payouts/format";
import type { RefundablePlayer } from "@/services/refunds/part-of-fee";

const FIELD =
  "font-lato bg-bg-raised border-border text-text-primary placeholder:text-text-muted focus:border-gold-bright rounded-lg border px-3 py-2 text-sm focus:outline-none disabled:opacity-50";

const playersLabel = (count: number) =>
  count === 1 ? "1 player" : `${count} players`;

export default function RefundPartForm({
  tournamentId,
  players,
}: {
  tournamentId: string;
  players: RefundablePlayer[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();

  const available = players.filter((p) => !p.refund_waiting);
  const selected = available.filter((p) => chosen.has(p.registration_id));
  const allChosen =
    available.length > 0 && selected.length === available.length;
  const amountCents = parseRinggitToCents(amount);
  const least = Math.min(...selected.map((p) => p.refundable_cents));

  const problems = {
    players: selected.length === 0 ? "Choose who to refund." : null,
    amount: !amountCents
      ? "Enter an amount in RM, with at most 2 decimal places."
      : selected.length > 0 && amountCents > least
        ? `One of the chosen players only has ${formatRinggit(least)} left to refund.`
        : null,
    note: note.trim() ? null : "Give a reason. The players see it.",
  };
  const shown = attempted
    ? problems
    : { players: null, amount: null, note: null };
  const locked = isPending || confirming;

  function toggle(id: string) {
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function review(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setDone(null);
    setAttempted(true);
    if (problems.players || problems.amount || problems.note) {
      showFirstError();
      return;
    }
    setConfirming(true);
  }

  function refund() {
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/admin/tournaments/${tournamentId}/refunds`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            registration_ids: selected.map((p) => p.registration_id),
            amount_cents: amountCents,
            note: note.trim(),
          }),
        },
      ).catch(() => null);
      const json = await res?.json().catch(() => null);
      setConfirming(false);
      if (!res?.ok) {
        setError(json?.error?.message ?? "The refunds couldn't be made.");
        return;
      }
      setDone(
        `Refunding ${formatRinggit(json.data.total_cents)} to ${playersLabel(json.data.refunds)}. The payers are emailed once CHIP confirms it.`,
      );
      setChosen(new Set());
      setAmount("");
      setNote("");
      setAttempted(false);
      router.refresh();
    });
  }

  return (
    <section className="mx-auto max-w-5xl px-6 pb-12">
      <h2 className="font-cinzel text-text-primary mb-1 text-base font-bold tracking-wide">
        Refund part of the fee
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        For players who were charged too much. They keep their places, and our
        commission is worked out again on what they end up paying.
      </p>
      <form
        ref={formRef}
        onSubmit={review}
        noValidate
        className="card flex flex-col gap-4 px-5 py-4"
      >
        <fieldset disabled={locked} className="min-w-0">
          <legend className="font-lato text-text-secondary mb-2 text-sm font-medium">
            Players
          </legend>
          <label className="font-lato text-text-primary border-border flex items-center gap-2 border-b pb-2 text-sm">
            <input
              type="checkbox"
              checked={allChosen}
              disabled={available.length === 0}
              onChange={() =>
                setChosen(
                  new Set(
                    allChosen ? [] : available.map((p) => p.registration_id),
                  ),
                )
              }
            />
            Everyone
          </label>
          <div className="max-h-72 overflow-y-auto py-1">
            {players.map((p) => (
              <label
                key={p.registration_id}
                className="font-lato text-text-primary flex items-center gap-2 py-1 text-sm"
              >
                <input
                  type="checkbox"
                  checked={chosen.has(p.registration_id) && !p.refund_waiting}
                  disabled={p.refund_waiting}
                  onChange={() => toggle(p.registration_id)}
                />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <span className="text-text-muted text-xs whitespace-nowrap">
                  {p.refund_waiting
                    ? "Refund on its way"
                    : p.refundable_cents < p.gross_amount_cents
                      ? `${formatRinggit(p.refundable_cents)} left of ${formatRinggit(p.gross_amount_cents)}`
                      : `Paid ${formatRinggit(p.gross_amount_cents)}`}
                </span>
              </label>
            ))}
          </div>
          {shown.players && (
            <p
              {...FORM_ERROR}
              role="alert"
              className="font-lato text-danger text-xs outline-none"
            >
              {shown.players}
            </p>
          )}
        </fieldset>
        <label className="font-lato text-text-secondary flex flex-col gap-1 text-sm font-medium">
          Refund for each player (RM)
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={locked}
            placeholder="e.g. 30.00"
            className={`${FIELD} w-40`}
            {...errorAttributes("refund-amount-error", shown.amount)}
          />
        </label>
        {shown.amount && (
          <p
            id="refund-amount-error"
            role="alert"
            className="font-lato text-danger -mt-3 text-xs"
          >
            {shown.amount}
          </p>
        )}
        <label className="font-lato text-text-secondary flex flex-col gap-1 text-sm font-medium">
          Reason
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={locked}
            rows={2}
            maxLength={MAX_REFUND_NOTE_LENGTH}
            className={FIELD}
            {...errorAttributes(
              "refund-note-error",
              shown.note,
              "refund-note-hint",
            )}
          />
        </label>
        <p
          id="refund-note-hint"
          className="font-lato text-text-muted -mt-3 text-xs"
        >
          The payer, the players and the organizer see this.
        </p>
        {shown.note && (
          <p
            id="refund-note-error"
            role="alert"
            className="font-lato text-danger -mt-3 text-xs"
          >
            {shown.note}
          </p>
        )}
        {confirming ? (
          <div className="flex flex-col gap-3">
            <p className="font-lato text-text-primary text-sm">
              Refund {formatRinggit(amountCents ?? 0)} each to{" "}
              {playersLabel(selected.length)},{" "}
              <strong>
                {formatRinggit((amountCents ?? 0) * selected.length)}
              </strong>{" "}
              in total? This can&apos;t be undone.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={refund}
                disabled={isPending}
                className="btn-primary w-auto! px-4 py-2"
              >
                {isPending ? "Refunding…" : "Refund"}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={isPending}
                className="btn-secondary px-4 py-2"
              >
                Go back
              </button>
            </div>
          </div>
        ) : (
          <button
            type="submit"
            className="btn-primary w-auto! self-start px-4 py-2"
          >
            Review refund
          </button>
        )}
        {error && (
          <p role="alert" className="font-lato text-danger text-sm">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="font-lato text-success text-sm">
            {done}
          </p>
        )}
      </form>
    </section>
  );
}
