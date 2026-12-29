"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  PRICING_PLANS,
  PRICING_PLAN_LABELS,
} from "@/lib/reference/pricing-plan";
import type { PlanChange } from "@/services/organizations/pricing-plan";

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString("en-MY", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  });

interface Props {
  organizationId: string;
  plans: PlanChange[];
  canChange: boolean;
}

export default function PricingPlanCard({
  organizationId,
  plans,
  canChange,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = plans[0]?.plan ?? "standard";
  const next = PRICING_PLANS.find((plan) => plan !== current)!;

  function close() {
    setOpen(false);
    setReason("");
    setError(null);
  }

  async function save() {
    if (!reason.trim()) {
      setError("Give a reason for the change.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/admin/organizations/${organizationId}/pricing-plan`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ plan: next, reason: reason.trim() }),
        },
      );
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setError(json?.error?.message ?? "Couldn't change the plan.");
        return;
      }
      close();
      router.refresh();
    } catch {
      setError("A network error occurred. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card mb-4 overflow-hidden">
      <div className="border-border bg-bg-raised border-b px-5 py-3">
        <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
          Pricing Plan
        </h2>
      </div>
      <div className="font-lato flex flex-col gap-4 px-5 py-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-text-primary font-semibold">
            {PRICING_PLAN_LABELS[current]}
          </p>
          {canChange && !open && (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 font-semibold transition-colors"
            >
              Change plan
            </button>
          )}
        </div>

        {open && (
          <div className="border-border flex flex-col gap-3 rounded-lg border p-4">
            <p className="text-text-secondary">
              Move this organization from {PRICING_PLAN_LABELS[current]} to{" "}
              <strong className="text-text-primary">
                {PRICING_PLAN_LABELS[next]}
              </strong>
              . It applies only to tournaments published from now on. Its owner
              and admins are emailed.
            </p>
            <label
              htmlFor="pricing-plan-reason"
              className="text-text-muted text-xs"
            >
              Reason, for example the certificate reference. Only platform
              admins see it.
            </label>
            <textarea
              id="pricing-plan-reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              rows={3}
              maxLength={1000}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "pricing-plan-error" : undefined}
              className="bg-bg-raised border-border text-text-primary focus:border-gold-dim resize-vertical w-full rounded-lg border px-3 py-2 focus:outline-none"
            />
            {error && (
              <p
                id="pricing-plan-error"
                role="alert"
                className="text-danger text-xs"
              >
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                disabled={saving}
                className="bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 font-semibold transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="btn-primary rounded-md px-4 py-2 disabled:opacity-50"
              >
                {saving ? "Saving…" : `Move to ${PRICING_PLAN_LABELS[next]}`}
              </button>
            </div>
          </div>
        )}

        <ol className="flex flex-col gap-2">
          {plans.map((change) => (
            <li key={change.id} className="text-text-muted">
              <span className="text-text-secondary">
                {PRICING_PLAN_LABELS[change.plan]}
              </span>{" "}
              from {dateOf(change.created_at)}
              {change.reason && (
                <p className="text-text-secondary mt-0.5 whitespace-pre-line">
                  {change.reason}
                </p>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
