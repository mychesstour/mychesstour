"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import BankHolderNameCheck from "@/components/BankHolderNameCheck";
import RetryRegistrationButton from "@/app/admin/bank-accounts/_components/RetryRegistrationButton";
import type {
  ApplicationDetail,
  ApplicationEvent,
  ApprovalStatus,
  OrgLink,
  OrgLinks,
  PlayerProfile,
  RegistrationNumberMatch,
} from "../page";
import type { DocumentGuidance } from "@/lib/organizations/document-guidance";
import { ORG_ENTITY_LABELS } from "@/lib/reference/org-entity";

const ENTITY_LABELS: Record<string, string> = ORG_ENTITY_LABELS;

const BANK_STATUS_LABELS: Record<string, string> = {
  pending: "Awaiting verification",
  verified: "Verified",
  rejected: "Rejected",
  name_mismatch: "Holder name doesn't match: waiting for review",
};

const STATUS_CONFIG: Record<
  ApprovalStatus,
  { label: string; className: string }
> = {
  pending: {
    label: "Pending",
    className: "bg-warning/15 text-warning border border-warning/20",
  },
  approved: {
    label: "Approved",
    className: "bg-success/10 text-success border border-success/20",
  },
  rejected: {
    label: "Rejected",
    className: "bg-danger/15 text-danger border border-danger/20",
  },
};

const EVENT_LABELS: Record<ApplicationEvent["event"], string> = {
  submitted: "Submitted",
  resubmitted: "Amended and resubmitted",
  approved: "Approved",
  rejected: "Rejected",
};

/**
 * Every submission and decision on the application, oldest first (#582). A
 * resubmission is a new application row (#1095), so this is where the
 * reviewer sees what was asked for last time.
 */
function ApplicationHistory({ history }: { history: ApplicationEvent[] }) {
  return (
    <section className="card mb-4 overflow-hidden">
      <div className="border-border bg-bg-raised border-b px-5 py-3">
        <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
          Application History
        </h2>
      </div>
      <ol className="flex flex-col gap-3 px-5 py-4">
        {history.map((entry) => (
          <li key={entry.id} className="font-lato text-sm">
            <span className="text-text-primary font-semibold">
              {EVENT_LABELS[entry.event]}
            </span>
            <span className="text-text-muted">
              {" "}
              ·{" "}
              {new Date(entry.created_at).toLocaleString("en-MY", {
                day: "numeric",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
              {entry.actor &&
                ` · ${[entry.actor.first_name, entry.actor.last_name].filter(Boolean).join(" ")}`}
            </span>
            {entry.review_note && (
              <p className="text-text-secondary mt-0.5">{entry.review_note}</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function RegistrationNumberWarning({
  number,
  matches,
}: {
  number: string | null;
  matches: RegistrationNumberMatch[];
}) {
  if (matches.length === 0) return null;
  const taken = matches.some((match) => match.status === "approved");
  return (
    <div
      role="alert"
      className="bg-warning/10 border-warning/20 mb-4 rounded-lg border p-4"
    >
      <p className="font-lato text-warning mb-2 text-sm font-semibold">
        Registration number {number} is also on:
      </p>
      <ul className="font-lato flex flex-col gap-1 text-sm">
        {matches.map((match) => (
          <li key={match.id}>
            <Link
              href={`/admin/applications/${match.id}`}
              className="text-gold-bright hover:underline"
            >
              {match.name}
            </Link>{" "}
            <span className="text-text-muted">
              ({STATUS_CONFIG[match.status].label.toLowerCase()})
            </span>
          </li>
        ))}
      </ul>
      <p className="font-lato text-text-secondary mt-2 text-xs">
        {taken
          ? "This application can't be approved while the number belongs to an approved organization."
          : "Only one of them can be approved."}
      </p>
    </div>
  );
}

function StatusBadge({ status }: { status: ApprovalStatus }) {
  const config = STATUS_CONFIG[status];
  return (
    <span
      className={`font-cinzel rounded-md px-2.5 py-1 text-xs font-bold tracking-widest whitespace-nowrap uppercase ${config.className}`}
    >
      {config.label}
    </span>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-border grid grid-cols-[140px_1fr] gap-x-4 gap-y-1 border-b py-2 last:border-0">
      <span className="font-lato text-text-muted pt-0.5 text-xs">{label}</span>
      <div className="font-lato text-text-primary text-sm">{children}</div>
    </div>
  );
}

function LinksDisplay({ links }: { links: OrgLinks | null }) {
  if (!links || links.length === 0)
    return <span className="text-text-muted">—</span>;

  return (
    <div className="flex flex-col gap-1">
      {links.map((entry: OrgLink) => (
        <span key={entry.label}>
          <span className="text-text-muted">{entry.label}:</span>{" "}
          <a
            href={entry.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-gold-bright break-all hover:underline"
          >
            {entry.url}
          </a>
        </span>
      ))}
    </div>
  );
}

function getPlayerProfile(
  raw: PlayerProfile | PlayerProfile[] | null | undefined,
): PlayerProfile | null {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw[0] ?? null;
  return raw;
}

interface Props {
  application: ApplicationDetail;
  guidance?: DocumentGuidance | null;
  pricingPlan?: React.ReactNode;
}

export default function ApplicationDetailClient({
  application,
  guidance,
  pricingPlan,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [sportsBodyVerified, setSportsBodyVerified] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const appliedDate = new Date(application.created_at).toLocaleDateString(
    "en-MY",
    { day: "numeric", month: "long", year: "numeric" },
  );

  const appliedTime = new Date(application.created_at).toLocaleTimeString(
    "en-MY",
    { hour: "2-digit", minute: "2-digit" },
  );

  const applicant = application.applicant;
  const profile = getPlayerProfile(applicant?.players);

  async function handleApprove() {
    setActionError(null);
    startTransition(async () => {
      const res = await fetch(`/api/v1/admin/applications/${application.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          sports_body_verified: sportsBodyVerified,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setActionError(json.error?.message ?? "Failed to approve application.");
        return;
      }
      router.push("/admin/applications");
      router.refresh();
    });
  }

  async function handleReject() {
    if (!rejectionReason.trim()) {
      setActionError("Please provide a rejection reason.");
      return;
    }
    setActionError(null);
    startTransition(async () => {
      const res = await fetch(`/api/v1/admin/applications/${application.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reject",
          review_note: rejectionReason.trim(),
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setActionError(json.error?.message ?? "Failed to reject application.");
        return;
      }
      router.push("/admin/applications");
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Link
          href="/admin/applications"
          className="font-lato text-text-muted hover:text-text-primary text-sm transition-colors"
        >
          ← Back
        </Link>
        <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
          {application.name}
        </h1>
        <StatusBadge status={application.status} />
      </div>

      <RegistrationNumberWarning
        number={application.registration_number}
        matches={application.registration_number_matches}
      />

      {/* Action bar */}
      {application.status === "pending" && (
        <div className="card mb-4 flex flex-wrap items-center gap-3 px-5 py-4">
          <span className="font-lato text-text-muted text-sm">
            Applied on {appliedDate} at {appliedTime}
            {applicant && (
              <>
                {" "}
                by{" "}
                <strong className="text-text-primary">
                  {applicant.first_name} {applicant.last_name}
                </strong>
              </>
            )}
          </span>
          {application.entity_type === "sports_body" && (
            <label className="font-lato text-text-secondary flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={sportsBodyVerified}
                onChange={(e) => setSportsBodyVerified(e.target.checked)}
                disabled={isPending}
              />
              Verified national or state sports body (sports body pricing)
            </label>
          )}
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              onClick={() => {
                setShowRejectForm((v) => !v);
                setActionError(null);
              }}
              disabled={isPending}
              className="font-lato bg-danger/10 text-danger border-danger/20 hover:bg-danger/20 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              Reject
            </button>
            <button
              type="button"
              onClick={handleApprove}
              disabled={isPending}
              className="font-lato bg-success/10 text-success border-success/20 hover:bg-success/20 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {isPending ? "Processing…" : "✓ Approve"}
            </button>
          </div>
        </div>
      )}

      {/* Rejection reason form */}
      {showRejectForm && application.status === "pending" && (
        <div className="bg-danger/10 border-danger/20 mb-4 rounded-lg border p-4">
          <p className="font-lato text-danger mb-3 text-sm font-semibold">
            Rejection Reason
          </p>
          <textarea
            value={rejectionReason}
            onChange={(e) => setRejectionReason(e.target.value)}
            placeholder="Explain why this application is being rejected. This will be communicated to the applicant."
            rows={3}
            className="font-lato bg-bg-raised border-border text-text-primary placeholder:text-text-muted focus:border-danger resize-vertical mb-3 w-full rounded-lg border px-3 py-2 text-sm focus:outline-none"
          />
          {actionError && (
            <p className="font-lato text-danger mb-2 text-xs">{actionError}</p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowRejectForm(false);
                setActionError(null);
              }}
              disabled={isPending}
              className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleReject}
              disabled={isPending}
              className="font-lato bg-danger hover:bg-danger/80 rounded-md px-4 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-50"
            >
              {isPending ? "Processing…" : "Confirm Rejection"}
            </button>
          </div>
        </div>
      )}

      {/* Action error (outside form, e.g. approve error) */}
      {actionError && !showRejectForm && (
        <p className="font-lato text-danger mb-4 text-xs">{actionError}</p>
      )}

      {/* Rejection reason display (already rejected) */}
      {application.status === "rejected" && application.review_note && (
        <div className="bg-danger/10 border-danger/20 mb-4 rounded-lg border p-4">
          <p className="font-lato text-danger mb-1 text-xs font-semibold tracking-wide uppercase">
            Rejection Reason
          </p>
          <p className="font-lato text-text-primary text-sm">
            {application.review_note}
          </p>
        </div>
      )}

      {pricingPlan}

      {application.history.length > 0 && (
        <ApplicationHistory history={application.history} />
      )}

      {/* Organization details */}
      <section className="card mb-4 overflow-hidden">
        <div className="border-border bg-bg-raised border-b px-5 py-3">
          <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
            Organization Details
          </h2>
        </div>
        <div className="px-5 py-4">
          <DetailRow label="Name">{application.name}</DetailRow>
          <DetailRow label="Description">
            {application.description ?? (
              <span className="text-text-muted">—</span>
            )}
          </DetailRow>
          <DetailRow label="Links">
            <LinksDisplay links={application.links} />
          </DetailRow>
          <DetailRow label="Email">
            {application.email ?? <span className="text-text-muted">—</span>}
          </DetailRow>
          <DetailRow label="Phone">
            {application.phone ?? <span className="text-text-muted">—</span>}
          </DetailRow>
        </div>
      </section>

      {/* Banking — where this organization's payouts would go */}
      <section className="card mb-4 overflow-hidden">
        <div className="border-border bg-bg-raised border-b px-5 py-3">
          <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
            Banking
          </h2>
        </div>
        <div className="px-5 py-4">
          {application.bank_account ? (
            <>
              <DetailRow label="Bank">
                {application.bank_account.bank_name}{" "}
                <span className="text-text-muted">
                  ({application.bank_account.bank_code})
                </span>
              </DetailRow>
              <DetailRow label="Account Holder">
                {application.bank_account.account_holder}
              </DetailRow>
              <DetailRow label="Bank's Holder Name">
                <BankHolderNameCheck
                  bankHolderName={
                    application.bank_account.gateway_bank_holder_name
                  }
                  check={application.bank_account.name_check}
                  underReview={
                    application.bank_account.status === "name_mismatch"
                  }
                />
              </DetailRow>
              {/* Last 4 only. No surface in this application ever renders or
                  returns the full number. */}
              <DetailRow label="Account Number">
                •••• {application.bank_account.account_number_last4}
              </DetailRow>
              <DetailRow label="Status">
                {BANK_STATUS_LABELS[application.bank_account.status] ??
                  application.bank_account.status}
                {application.bank_account.rejection_reason && (
                  <span className="text-text-muted">
                    {" "}
                    — {application.bank_account.rejection_reason}
                  </span>
                )}
                {!application.bank_account.is_active && (
                  <span className="text-text-muted"> (inactive)</span>
                )}
              </DetailRow>
              {application.bank_account.verified_at && (
                <DetailRow label="Verified On">
                  {new Date(
                    application.bank_account.verified_at,
                  ).toLocaleDateString("en-MY", {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })}
                </DetailRow>
              )}
              {application.bank_account.waiting && (
                <DetailRow label="Waiting">
                  {application.bank_account.waiting},{" "}
                  {application.bank_account.registered_with_gateway
                    ? "registered with CHIP, no verdict yet"
                    : "not registered with CHIP yet"}
                </DetailRow>
              )}
              {application.bank_account.waiting &&
                application.status === "approved" && (
                  <div className="pt-2">
                    <RetryRegistrationButton
                      bankAccountId={application.bank_account.id}
                      registered={
                        application.bank_account.registered_with_gateway
                      }
                    />
                  </div>
                )}
            </>
          ) : (
            <p className="font-lato text-text-muted text-sm">
              No bank account on file. Organizations add one in their settings
              once approved.
            </p>
          )}
        </div>
      </section>

      {/* Verification documents (KYB) */}
      <section className="card mb-4 overflow-hidden">
        <div className="border-border bg-bg-raised border-b px-5 py-3">
          <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
            Verification Documents
          </h2>
        </div>
        <div className="px-5 py-4">
          <DetailRow label="Entity Type">
            {application.entity_type ? (
              (ENTITY_LABELS[application.entity_type] ??
              application.entity_type)
            ) : (
              <span className="text-text-muted">—</span>
            )}
          </DetailRow>
          <DetailRow label="Registration No.">
            {application.registration_number ?? (
              <span className="text-text-muted">—</span>
            )}
          </DetailRow>
          <DetailRow label="Registered Name">
            {application.registered_name ?? (
              <span className="text-text-muted">Not given</span>
            )}
          </DetailRow>
          {guidance && (
            <DetailRow label="Required">{guidance.required}</DetailRow>
          )}
          {guidance?.helpful && (
            <DetailRow label="Also Helpful">{guidance.helpful}</DetailRow>
          )}
          <DetailRow label="Documents">
            {application.documents.length === 0 ? (
              <span className="text-text-muted">
                No documents were submitted.
              </span>
            ) : (
              <div className="flex flex-col gap-1">
                {application.documents.map((doc) => (
                  <span key={doc.id}>
                    {doc.url ? (
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-gold-bright break-all hover:underline"
                      >
                        {doc.original_filename ?? "View document"}
                      </a>
                    ) : (
                      <span className="text-danger">
                        {doc.original_filename ?? "Document"} — link unavailable
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </DetailRow>
          <p className="font-lato text-text-muted mt-3 text-xs">
            Document links expire 5 minutes after this page was loaded. Reload
            to get fresh ones.
          </p>
        </div>
      </section>

      {/* Past tournament references */}
      <section className="card mb-4 overflow-hidden">
        <div className="border-border bg-bg-raised border-b px-5 py-3">
          <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
            Past Tournament References
          </h2>
        </div>
        <div className="px-5 py-4">
          {application.past_tournament_refs ? (
            <p className="font-lato text-text-primary text-sm leading-relaxed whitespace-pre-wrap">
              {application.past_tournament_refs}
            </p>
          ) : (
            <p className="font-lato text-text-muted text-sm">
              No tournament references provided.
            </p>
          )}
        </div>
      </section>

      {/* Applicant account info */}
      <section className="card mb-4 overflow-hidden">
        <div className="border-border bg-bg-raised border-b px-5 py-3">
          <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
            Applicant Account
          </h2>
        </div>
        <div className="px-5 py-4">
          {applicant ? (
            <>
              <DetailRow label="Name">
                {applicant.first_name} {applicant.last_name}
              </DetailRow>
              <DetailRow label="Email">{applicant.email}</DetailRow>
              <DetailRow label="Account Created">
                {new Date(applicant.created_at).toLocaleDateString("en-MY", {
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })}
              </DetailRow>
              <DetailRow label="Player Profile">
                {profile ? (
                  <span>
                    {profile.title && (
                      <span className="font-semibold">{profile.title} · </span>
                    )}
                    {profile.fide_id ? (
                      <>
                        FIDE ID: {profile.fide_id}
                        {!profile.fide_rating_verified &&
                          " (not confirmed yet)"}
                      </>
                    ) : (
                      "No FIDE ID"
                    )}
                    {profile.fide_rapid_rating != null && (
                      <> · Rapid {profile.fide_rapid_rating}</>
                    )}
                    {profile.fide_standard_rating != null && (
                      <> · Standard {profile.fide_standard_rating}</>
                    )}
                    {!profile.fide_id &&
                      !profile.title &&
                      !profile.fide_rapid_rating &&
                      !profile.fide_standard_rating && (
                        <span className="text-text-muted">
                          No rating information
                        </span>
                      )}
                    {profile.fide_name_verified === false && (
                      <span
                        className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-semibold text-amber-500"
                        title={
                          profile.fide_name
                            ? `FIDE lists this ID as "${profile.fide_name}"`
                            : undefined
                        }
                      >
                        ⚠ FIDE name mismatch
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-text-muted">No player profile</span>
                )}
              </DetailRow>
            </>
          ) : (
            <p className="font-lato text-text-muted text-sm">
              Applicant information not available.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
