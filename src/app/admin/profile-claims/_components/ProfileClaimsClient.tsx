"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import AdminBackLink from "@/app/admin/_components/AdminBackLink";
import {
  formatCalendarDate,
  formatInstantDate,
} from "@/lib/tournaments/datetime";
import type { ProfileClaim } from "@/services/profile-claims/queue";

const TABS = [
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
] as const;

type Tab = (typeof TABS)[number]["key"];

const normalized = (name: string) => name.replace(/\s/g, "").toLowerCase();

function Match({ same }: { same: boolean }) {
  return (
    <span
      className={`font-lato rounded-md px-2 py-0.5 text-xs font-semibold ${
        same ? "bg-success/15 text-success" : "bg-warning/15 text-warning"
      }`}
    >
      {same ? "Same" : "Different"}
    </span>
  );
}

function Comparison({ claim }: { claim: ProfileClaim }) {
  const { claimant, profile } = claim;
  const rows = [
    {
      label: "Name",
      account: claimant.name,
      old: profile.name,
      same: normalized(claimant.name) === normalized(profile.name),
    },
    {
      label: "Date of birth",
      account: formatDate(claimant.date_of_birth),
      old: formatDate(profile.date_of_birth),
      same: claimant.date_of_birth === profile.date_of_birth,
    },
  ];
  return (
    <div className="overflow-x-auto">
      <table className="font-lato text-text-primary w-full text-left text-sm">
        <thead className="text-text-muted text-xs">
          <tr>
            <th className="py-1 pr-3 font-normal">
              <span className="sr-only">Detail</span>
            </th>
            <th className="py-1 pr-3 font-normal">Claimant&apos;s account</th>
            <th className="py-1 pr-3 font-normal">Old profile</th>
            <th className="py-1 font-normal">
              <span className="sr-only">Comparison</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th className="text-text-muted py-1 pr-3 text-xs font-normal">
                {row.label}
              </th>
              <td className="py-1 pr-3">{row.account || "—"}</td>
              <td className="py-1 pr-3">{row.old || "—"}</td>
              <td className="py-1">
                <Match same={row.same} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatDate(date: string | null): string {
  return date ? formatCalendarDate(date) : "";
}

const ID_TYPE_LABELS = {
  nric: "MyKad or MyKid",
  passport: "passport",
} as const;

const STATUS_LABELS = {
  pending_payment: "Waiting for payment",
  confirmed: "Played or entered",
  cancelled: "Not completed",
  withdrawn: "Withdrawn",
} as const;

function ClaimCard({ claim }: { claim: ProfileClaim }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState<"approve" | "reject" | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { claimant, profile } = claim;
  const pending = claim.status === "pending";

  function open(action: "approve" | "reject") {
    setConfirming((current) => (current === action ? null : action));
    setError(null);
  }

  function submit() {
    if (confirming === "reject" && !reason.trim()) {
      setError("Give a reason for the rejection.");
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const res = await fetch(`/api/v1/admin/profile-claims/${claim.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            confirming === "reject"
              ? { action: "reject", review_note: reason.trim() }
              : { action: "approve" },
          ),
        });
        if (!res.ok) {
          const json = await res.json().catch(() => null);
          setError(json?.error?.message ?? "Failed to review the claim.");
          return;
        }
        router.refresh();
      } catch {
        setError("Couldn't reach the server. Try again.");
      }
    });
  }

  return (
    <article className="card flex flex-col gap-4 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-lato text-text-primary text-sm font-semibold">
            {profile.name}
          </h2>
          <p className="font-lato text-text-muted mt-0.5 text-xs break-all">
            Claimed by {claimant.email}, account opened{" "}
            {formatInstantDate(claimant.created_at)}
          </p>
        </div>
        <span className="font-lato text-text-muted text-xs">
          Requested {formatInstantDate(claim.created_at)}
        </span>
      </div>

      {pending && <Comparison claim={claim} />}

      <p className="font-lato text-text-secondary text-sm">
        The name and identity document the claimant entered matched the old
        profile
        {profile.id_type && profile.id_last4
          ? ` (${ID_TYPE_LABELS[profile.id_type]} ending ${profile.id_last4})`
          : ""}
        .
      </p>
      {pending && claimant.account_closed && (
        <p className="font-lato text-danger text-sm">
          The claimant has closed their account. Reject this claim.
        </p>
      )}
      {pending && profile.has_guardian && (
        <p className="font-lato text-danger text-sm">
          Someone looks after this profile again. Reject this claim.
        </p>
      )}

      <div>
        <h3 className="font-lato text-text-muted text-xs tracking-wide uppercase">
          Tournament history
        </h3>
        {profile.history.length === 0 ? (
          <p className="font-lato text-text-secondary mt-1 text-sm">
            No tournament entries.
          </p>
        ) : (
          <ul className="font-lato text-text-primary mt-1 space-y-1 text-sm">
            {profile.history.map((entry) => (
              <li key={entry.tournament_id}>
                <Link
                  href={`/admin/tournaments/${entry.tournament_id}`}
                  className="hover:text-gold-bright transition-colors"
                >
                  {entry.tournament_name}
                </Link>
                <span className="text-text-muted text-xs">
                  {entry.start_date && ` · ${formatDate(entry.start_date)}`}
                  {` · ${STATUS_LABELS[entry.status]}`}
                  {entry.prize && ` · Prize: ${entry.prize}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {claim.review_note && (
        <div className="bg-bg-raised border-border rounded-lg border p-3">
          <h3 className="font-lato text-text-muted text-xs font-semibold tracking-wide uppercase">
            Reason for the rejection
          </h3>
          <p className="font-lato text-text-primary mt-1 text-sm whitespace-pre-wrap">
            {claim.review_note}
          </p>
        </div>
      )}

      {pending && (
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => open("reject")}
            aria-expanded={confirming === "reject"}
            disabled={isPending}
            className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
          >
            Reject
          </button>
          <button
            type="button"
            onClick={() => open("approve")}
            aria-expanded={confirming === "approve"}
            disabled={isPending}
            className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
          >
            Approve
          </button>
        </div>
      )}

      {confirming && (
        <div className="bg-bg-raised border-border rounded-lg border p-4">
          {confirming === "reject" ? (
            <label className="font-lato text-text-primary block text-sm font-semibold">
              Reason for rejecting (the claimant sees this)
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                maxLength={1000}
                className="font-lato bg-bg-base border-border text-text-primary focus:border-gold-bright mt-2 w-full resize-y rounded-lg border px-3 py-2 text-sm font-normal focus:outline-none"
              />
            </label>
          ) : (
            <p className="font-lato text-text-primary text-sm">
              This links the old profile to {claimant.email} and moves
              everything from their newer profile onto it. It can&apos;t be
              undone.
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirming(null);
                setError(null);
              }}
              disabled={isPending}
              className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={isPending}
              className={
                confirming === "reject"
                  ? "font-lato bg-danger hover:bg-danger/80 rounded-md px-4 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-50"
                  : "btn-primary px-4 py-2 text-sm"
              }
            >
              {isPending
                ? "Saving…"
                : confirming === "reject"
                  ? "Confirm rejection"
                  : "Confirm approval"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="font-lato text-danger text-xs">
          {error}
        </p>
      )}
    </article>
  );
}

export default function ProfileClaimsClient({
  claims,
}: {
  claims: ProfileClaim[];
}) {
  const [tab, setTab] = useState<Tab>("pending");
  const shown = claims.filter((claim) => claim.status === tab);

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <AdminBackLink />
      <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
        Profile Claims
      </h1>
      <p className="font-lato text-text-muted mt-1 mb-6 text-sm">
        A player whose profile no longer has a guardian signed up and asked for
        it back. Check that it is the same person before you approve.
      </p>

      <div className="border-border mb-5 flex gap-0 border-b">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={`font-lato border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
              tab === key
                ? "text-text-primary border-gold-bright"
                : "text-text-muted hover:text-text-primary border-transparent"
            }`}
          >
            {label}
            <span className="ml-1.5 text-xs">
              ({claims.filter((claim) => claim.status === key).length})
            </span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="font-lato text-text-muted px-5 py-10 text-center text-sm">
          No {tab} claims.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {shown.map((claim) => (
            <ClaimCard key={claim.id} claim={claim} />
          ))}
        </div>
      )}
    </div>
  );
}
