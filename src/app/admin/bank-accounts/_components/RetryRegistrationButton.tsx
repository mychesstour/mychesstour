"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

const OUTCOMES: Record<string, { ok: boolean; message: string }> = {
  verified: { ok: true, message: "CHIP verified the account." },
  rejected: { ok: true, message: "CHIP rejected the account." },
  name_mismatch: {
    ok: true,
    message:
      "CHIP verified it, but the holder name doesn't match. It is waiting for a name review.",
  },
  pending: {
    ok: true,
    message:
      "CHIP has it and is still verifying. Its verdict arrives by webhook, and the daily run checks again.",
  },
  skipped: {
    ok: false,
    message: "This account is no longer waiting for verification.",
  },
  insufficient_balance: {
    ok: false,
    message:
      "CHIP refused it: the Send balance can't cover the verification fee. Top up the balance, then retry.",
  },
  error: {
    ok: false,
    message:
      "CHIP couldn't be reached, or its answer couldn't be saved. Try again later; the daily run retries too.",
  },
};

export default function RetryRegistrationButton({
  bankAccountId,
  registered,
}: {
  bankAccountId: string;
  registered: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );

  function retry() {
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/admin/bank-accounts/${bankAccountId}/register`,
        { method: "POST" },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({
          ok: false,
          message: json.error?.message ?? "The retry didn't go through.",
        });
        return;
      }
      setResult(OUTCOMES[json.data?.outcome] ?? OUTCOMES.error);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={retry}
        disabled={isPending}
        className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim self-start rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
      >
        {isPending
          ? "Checking with CHIP…"
          : registered
            ? "Check with CHIP"
            : "Register with CHIP"}
      </button>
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
