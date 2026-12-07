"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import AdminBackLink from "@/app/admin/_components/AdminBackLink";
import {
  formatCalendarDate,
  formatInstantDate,
} from "@/lib/tournaments/datetime";
import { formatRate, parseRate } from "@/lib/commission/rate";
import type {
  CommissionChange,
  CommissionSchedule,
} from "@/services/commission/schedule";

interface Props {
  schedule: CommissionSchedule | null;
  loadFailed: boolean;
  now: string;
  today: string;
  earliestIncrease: string;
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

function effectiveLabel(change: CommissionChange): string {
  return formatInstantDate(change.effective_at, "Asia/Kuala_Lumpur", {
    withZone: false,
  });
}

function statusOf(
  change: CommissionChange,
  schedule: CommissionSchedule,
  now: string,
): { label: string; className: string } {
  if (change.cancelled_at) {
    return {
      label: `Cancelled${change.cancelled_by ? ` by ${change.cancelled_by}` : ""}`,
      className: "text-text-muted",
    };
  }
  if (change.id === schedule.current?.id)
    return { label: "In effect", className: "text-success" };
  if (Date.parse(change.effective_at) > Date.parse(now)) {
    return { label: "Scheduled", className: "text-warning" };
  }
  return { label: "Replaced", className: "text-text-muted" };
}

function CancelButton({ change }: { change: CommissionChange }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function cancel() {
    setError(null);
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/admin/commission-changes/${change.id}/cancel`,
        {
          method: "POST",
        },
      );
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error?.message ?? "The change couldn't be cancelled.");
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={cancel}
        disabled={isPending}
        className="font-lato bg-danger/10 text-danger border-danger/20 hover:bg-danger/20 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
      >
        {isPending ? "Cancelling…" : "Cancel this change"}
      </button>
      {error && (
        <p role="alert" className="font-lato text-danger text-xs">
          {error}
        </p>
      )}
    </div>
  );
}

function ScheduleForm({
  current,
  disabled,
  today,
  earliestIncrease,
}: {
  current: number | null;
  disabled: boolean;
  today: string;
  earliestIncrease: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [rateInput, setRateInput] = useState("");
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);

  const rate = parseRate(rateInput);
  const isIncrease = rate !== null && current !== null && rate > current;
  const minDate = isIncrease ? earliestIncrease : today;
  const rateProblem =
    rateInput.trim() && rate === null
      ? "Enter a rate between 0 and 100, with at most 2 decimal places."
      : rate !== null && rate === current
        ? `The commission is already ${formatRate(rate)}.`
        : null;
  const dateProblem =
    rate !== null && date && date < minDate
      ? isIncrease
        ? `An increase can take effect no earlier than ${formatCalendarDate(earliestIncrease)}.`
        : "The date can't be in the past."
      : null;
  const ready =
    !disabled && rate !== null && !!date && !rateProblem && !dateProblem;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setError(null);
    startTransition(async () => {
      const res = await fetch("/api/v1/admin/commission-changes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rate: rateInput.trim(), effective_date: date }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error?.message ?? "The change couldn't be scheduled.");
        return;
      }
      setRateInput("");
      setDate(today);
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="card flex flex-col gap-4 px-5 py-4">
      {disabled && (
        <p className="font-lato text-warning text-sm">
          Only one change can be pending at a time. Cancel the scheduled change
          above to schedule a different one.
        </p>
      )}
      <ul className="font-lato text-text-secondary list-disc pl-5 text-sm">
        <li>
          <strong>Increase:</strong> takes 28 days&apos; notice. The earliest
          date is {formatCalendarDate(earliestIncrease)}.
        </li>
        <li>
          <strong>Reduction:</strong> any date, including today.
        </li>
        <li>A change takes effect at 00:00 Malaysia time on its date.</li>
      </ul>
      <div className="flex flex-wrap gap-4">
        <label className="font-lato text-text-secondary flex flex-col gap-1 text-sm font-medium">
          New rate (%)
          <input
            type="text"
            inputMode="decimal"
            value={rateInput}
            onChange={(e) => setRateInput(e.target.value)}
            disabled={disabled || isPending}
            placeholder="e.g. 7.25"
            className="font-lato bg-bg-raised border-border text-text-primary placeholder:text-text-muted focus:border-gold-bright w-32 rounded-lg border px-3 py-2 text-sm focus:outline-none disabled:opacity-50"
          />
        </label>
        <label className="font-lato text-text-secondary flex flex-col gap-1 text-sm font-medium">
          Effective date
          <input
            type="date"
            value={date}
            min={minDate}
            onChange={(e) => setDate(e.target.value)}
            disabled={disabled || isPending}
            className="font-lato bg-bg-raised border-border text-text-primary focus:border-gold-bright rounded-lg border px-3 py-2 text-sm focus:outline-none disabled:opacity-50"
          />
        </label>
      </div>
      {(rateProblem || dateProblem) && (
        <p className="font-lato text-danger text-xs">
          {rateProblem ?? dateProblem}
        </p>
      )}
      {ready && rate !== null && (
        <p
          data-testid="commission-preview"
          className="font-lato bg-bg-raised border-border text-text-primary rounded-md border px-4 py-3 text-sm"
        >
          Published tournaments keep their current rate. Tournaments published
          from {formatCalendarDate(date)} pay {formatRate(rate)}. All organizers
          will be emailed.
        </p>
      )}
      {error && (
        <p role="alert" className="font-lato text-danger text-xs">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={!ready || isPending}
        className="btn-primary self-start rounded-md px-4 py-2 text-sm disabled:opacity-50"
      >
        {isPending ? "Scheduling…" : "Schedule change"}
      </button>
    </form>
  );
}

export default function CommissionClient({
  schedule,
  loadFailed,
  now,
  today,
  earliestIncrease,
}: Props) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <AdminBackLink />
      <h1 className="font-cinzel text-text-primary mb-2 text-2xl font-bold tracking-wide">
        Platform commission
      </h1>
      <p className="font-lato text-text-muted mb-6 text-sm">
        MCT&apos;s commission is deducted from each entry fee the organizer
        receives. A tournament&apos;s rate is fixed when it&apos;s published, so
        a change applies only to tournaments published from its date.
      </p>

      {loadFailed || !schedule ? (
        <p role="alert" className="font-lato text-danger text-sm">
          The commission schedule couldn&apos;t be loaded. Refresh to try again.
        </p>
      ) : (
        <>
          <section className="mb-8 grid gap-3 sm:grid-cols-2">
            <div className="card px-5 py-4">
              <p className="font-lato text-text-muted text-xs tracking-wide uppercase">
                In effect now
              </p>
              <p className="font-cinzel text-text-primary mt-1 text-3xl font-bold">
                {schedule.current ? formatRate(schedule.current.rate) : "None"}
              </p>
              {schedule.current && (
                <p className="font-lato text-text-muted mt-1 text-xs">
                  Since {formatInstant(schedule.current.effective_at)}
                </p>
              )}
            </div>
            <div className="card flex flex-col gap-2 px-5 py-4">
              <p className="font-lato text-text-muted text-xs tracking-wide uppercase">
                Scheduled change
              </p>
              {schedule.pending ? (
                <>
                  <p className="font-cinzel text-text-primary text-3xl font-bold">
                    {formatRate(schedule.pending.rate)}
                  </p>
                  <p className="font-lato text-text-muted text-xs">
                    From {effectiveLabel(schedule.pending)}
                    {schedule.pending.scheduled_by &&
                      ` · scheduled by ${schedule.pending.scheduled_by}`}
                  </p>
                  <CancelButton change={schedule.pending} />
                </>
              ) : (
                <p className="font-lato text-text-secondary text-sm">
                  Nothing scheduled.
                </p>
              )}
            </div>
          </section>

          <section className="mb-8">
            <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
              Schedule a change
            </h2>
            <ScheduleForm
              current={schedule.current?.rate ?? null}
              disabled={!!schedule.pending}
              today={today}
              earliestIncrease={earliestIncrease}
            />
          </section>

          <section>
            <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
              History
            </h2>
            <div className="card overflow-x-auto">
              <table className="font-lato w-full text-left text-sm">
                <thead className="text-text-muted text-xs tracking-wide uppercase">
                  <tr>
                    <th className="px-4 py-2 font-medium">Rate</th>
                    <th className="px-4 py-2 font-medium">Effective</th>
                    <th className="px-4 py-2 font-medium">Scheduled by</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {schedule.history.map((change) => {
                    const status = statusOf(change, schedule, now);
                    return (
                      <tr key={change.id} className="border-border border-t">
                        <td className="text-text-primary px-4 py-2 font-semibold">
                          {formatRate(change.rate)}
                        </td>
                        <td className="text-text-secondary px-4 py-2">
                          {effectiveLabel(change)}
                        </td>
                        <td className="text-text-secondary px-4 py-2">
                          {change.scheduled_by ?? "—"}
                          <span className="text-text-muted block text-xs">
                            {formatInstant(change.created_at)}
                          </span>
                        </td>
                        <td className={`px-4 py-2 ${status.className}`}>
                          {status.label}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
