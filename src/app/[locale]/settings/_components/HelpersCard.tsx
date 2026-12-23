"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatInstantDate } from "@/lib/tournaments/datetime";
import {
  HELPER_RELATIONSHIPS,
  isHelperRelationship,
  type HelperRelationship,
} from "@/lib/guardianship/helper-relationships";
import type {
  HelpersOverview,
  HelperView,
  PendingHelperInvitation,
} from "@/services/guardianship/helpers";

function useHelperFormat() {
  const tRelationship = useTranslations("HelperRelationship");
  const locale = useLocale();
  return {
    relationship: (relationship: string) =>
      isHelperRelationship(relationship)
        ? tRelationship(relationship)
        : relationship.replace("_", " "),
    date: (iso: string) =>
      formatInstantDate(iso, undefined, { withZone: false, locale }),
  };
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const json = await res.json().catch(() => null);
  return json?.error?.message ?? fallback;
}

async function fetchOverview(): Promise<HelpersOverview | null> {
  try {
    const res = await fetch("/api/v1/me/helpers", { cache: "no-store" });
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    return null;
  }
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="font-cinzel text-gold-muted mb-2 text-xs font-semibold tracking-widest uppercase">
      {children}
    </h3>
  );
}

function PersonRow({
  person,
  actionLabel,
  confirmText,
  confirmLabel,
  onConfirm,
}: {
  person: HelperView;
  actionLabel: string;
  confirmText: string;
  confirmLabel: string;
  onConfirm: () => Promise<string | null>;
}) {
  const t = useTranslations("Helpers");
  const format = useHelperFormat();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = person.name ?? t("unnamed");

  async function confirm() {
    setBusy(true);
    setError(null);
    const failure = await onConfirm();
    setBusy(false);
    if (failure) setError(failure);
  }

  return (
    <li className="border-border border-b py-3 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-lato text-text-primary text-sm">{name}</p>
          <p className="font-lato text-text-muted text-xs">
            {t("since", {
              relationship: format.relationship(person.relationship),
              date: format.date(person.created_at),
            })}
          </p>
        </div>
        {!confirming && (
          <button
            type="button"
            className="font-lato text-text-muted hover:text-text-secondary text-sm underline"
            onClick={() => setConfirming(true)}
            aria-label={t("actionFor", { action: actionLabel, name })}
          >
            {actionLabel}
          </button>
        )}
      </div>
      {confirming && (
        <div className="mt-3 flex flex-col gap-2">
          <p className="font-lato text-text-secondary text-sm">{confirmText}</p>
          {error && (
            <p className="font-lato text-sm text-red-400" role="alert">
              {error}
            </p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              className="btn-secondary w-fit rounded-md"
              onClick={() => {
                setConfirming(false);
                setError(null);
              }}
              disabled={busy}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              className="btn-primary w-fit rounded-md"
              onClick={confirm}
              disabled={busy}
            >
              {busy ? t("working") : confirmLabel}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function InvitationRow({
  invitation,
  onWithdraw,
  onResend,
}: {
  invitation: PendingHelperInvitation;
  onWithdraw: () => Promise<string | null>;
  onResend: () => Promise<string | null>;
}) {
  const t = useTranslations("Helpers");
  const format = useHelperFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    const failure = await action();
    setBusy(false);
    if (failure) setError(failure);
  }

  const expired = invitation.state === "expired";

  return (
    <li className="border-border border-b py-3 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-lato text-text-primary text-sm">
            {invitation.target_email}
          </p>
          <p className="font-lato text-text-muted text-xs">
            {expired
              ? t("expired", {
                  relationship: format.relationship(invitation.relationship),
                })
              : t("waiting", {
                  relationship: format.relationship(invitation.relationship),
                  date: format.date(invitation.expires_at),
                })}
          </p>
        </div>
        <div className="flex gap-3">
          <button
            type="button"
            className="font-lato text-text-muted hover:text-text-secondary text-sm underline"
            disabled={busy}
            onClick={() => run(onResend)}
            aria-label={t("resendLabel", { email: invitation.target_email })}
          >
            {t("resend")}
          </button>
          <button
            type="button"
            className="font-lato text-text-muted hover:text-text-secondary text-sm underline"
            disabled={busy}
            onClick={() => run(onWithdraw)}
            aria-label={t("withdrawLabel", { email: invitation.target_email })}
          >
            {t("withdraw")}
          </button>
        </div>
      </div>
      {error && (
        <p className="font-lato mt-2 text-sm text-red-400" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

export default function HelpersCard() {
  const t = useTranslations("Helpers");
  const [overview, setOverview] = useState<HelpersOverview | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [email, setEmail] = useState("");
  const [relationship, setRelationship] = useState<HelperRelationship>("carer");
  const [sending, setSending] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);

  const apply = useCallback((data: HelpersOverview | null) => {
    if (data) setOverview(data);
    setLoadError(data === null);
  }, []);

  const load = useCallback(async () => apply(await fetchOverview()), [apply]);

  useEffect(() => {
    let cancelled = false;
    fetchOverview().then((data) => {
      if (!cancelled) apply(data);
    });
    return () => {
      cancelled = true;
    };
  }, [apply]);

  async function invite(
    to: string,
    as: HelperRelationship,
  ): Promise<string | null> {
    try {
      const res = await fetch("/api/v1/me/helpers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_email: to, relationship: as }),
      });
      if (!res.ok) {
        return errorMessage(res, t("sendFailed"));
      }
      const json = await res.json();
      setInviteNotice(
        json.data.email_sent
          ? t("sent", { email: json.data.target_email })
          : t("savedNotSent", { email: json.data.target_email }),
      );
      await load();
      return null;
    } catch {
      return t("networkError");
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setInviteError(null);
    setInviteNotice(null);
    const failure = await invite(email.trim(), relationship);
    setSending(false);
    if (failure) {
      setInviteError(failure);
    } else {
      setEmail("");
    }
  }

  async function remove(url: string, fallback: string): Promise<string | null> {
    try {
      const res = await fetch(url, { method: "DELETE" });
      if (!res.ok) return errorMessage(res, fallback);
      await load();
      return null;
    } catch {
      return t("networkError");
    }
  }

  return (
    <div className="card p-6">
      <h2 className="font-cinzel text-text-primary border-border mb-4 border-b pb-3 text-base font-semibold tracking-wider">
        {t("heading")}
      </h2>

      {loadError && (
        <p className="font-lato text-sm text-red-400" role="alert">
          {t("loadFailed")}
        </p>
      )}

      {!overview && !loadError && (
        <p className="font-lato text-text-muted text-sm">{t("loading")}</p>
      )}

      {overview && (
        <div className="flex flex-col gap-6">
          {overview.can_invite && (
            <section>
              <p className="font-lato text-text-muted mb-4 text-sm">
                {t("intro")}
              </p>

              {overview.helpers.length > 0 && (
                <div className="mb-4">
                  <SectionHeading>
                    {t("yourHelpers", { count: overview.helpers.length })}
                  </SectionHeading>
                  <ul>
                    {overview.helpers.map((helper) => (
                      <PersonRow
                        key={helper.guardianship_id}
                        person={helper}
                        actionLabel={t("remove")}
                        confirmText={t("removeConfirm", {
                          name: helper.name ?? t("thisHelper"),
                        })}
                        confirmLabel={t("removeHelper")}
                        onConfirm={() =>
                          remove(
                            `/api/v1/me/helpers/${helper.guardianship_id}`,
                            t("removeFailed"),
                          )
                        }
                      />
                    ))}
                  </ul>
                </div>
              )}

              {overview.invitations.length > 0 && (
                <div className="mb-4">
                  <SectionHeading>{t("invitations")}</SectionHeading>
                  <ul>
                    {overview.invitations.map((invitation) => (
                      <InvitationRow
                        key={invitation.id}
                        invitation={invitation}
                        onWithdraw={() =>
                          remove(
                            `/api/v1/me/helper-invitations/${invitation.id}`,
                            t("withdrawFailed"),
                          )
                        }
                        onResend={() =>
                          invite(
                            invitation.target_email,
                            invitation.relationship,
                          )
                        }
                      />
                    ))}
                  </ul>
                </div>
              )}

              {overview.has_helper ? (
                <p className="font-lato text-text-muted text-sm">
                  {t("changeHelper")}
                </p>
              ) : (
                <form onSubmit={handleInvite} className="flex flex-col gap-3">
                  <SectionHeading>{t("invite")}</SectionHeading>
                  <label className="font-lato text-text-secondary flex flex-col gap-1 text-sm">
                    {t("theirEmail")}
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="input"
                      autoComplete="off"
                    />
                  </label>
                  <label className="font-lato text-text-secondary flex flex-col gap-1 text-sm">
                    {t("theyAre")}
                    <select
                      value={relationship}
                      onChange={(e) =>
                        setRelationship(e.target.value as HelperRelationship)
                      }
                      className="input"
                    >
                      {HELPER_RELATIONSHIPS.map((value) => (
                        <option key={value} value={value}>
                          {t(`options.${value}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {inviteError && (
                    <p className="font-lato text-sm text-red-400" role="alert">
                      {inviteError}
                    </p>
                  )}
                  {inviteNotice && (
                    <p
                      className="font-lato text-sm text-emerald-400"
                      role="status"
                    >
                      {inviteNotice}
                    </p>
                  )}
                  <button
                    type="submit"
                    className="btn-primary w-fit rounded-md"
                    disabled={sending || !email.trim()}
                  >
                    {sending ? t("sending") : t("send")}
                  </button>
                </form>
              )}
            </section>
          )}

          {overview.helping.length > 0 && (
            <section>
              <SectionHeading>{t("helping")}</SectionHeading>
              <ul>
                {overview.helping.map((player) => (
                  <PersonRow
                    key={player.guardianship_id}
                    person={player}
                    actionLabel={t("stepDown")}
                    confirmText={t("stepDownConfirm", {
                      name: player.name ?? t("thisPlayer"),
                    })}
                    confirmLabel={t("stepDown")}
                    onConfirm={() =>
                      remove(
                        `/api/v1/me/helpers/${player.guardianship_id}`,
                        t("stepDownFailed"),
                      )
                    }
                  />
                ))}
              </ul>
            </section>
          )}

          {!overview.can_invite && overview.acts_for_others && (
            <p className="font-lato text-text-muted text-sm">
              {t.rich("actsForOthers", {
                link: (chunks) => (
                  <Link
                    href="/settings/dependents"
                    className="text-gold-muted hover:text-gold-bright underline"
                  >
                    {chunks}
                  </Link>
                ),
              })}
            </p>
          )}

          {!overview.can_invite &&
            !overview.acts_for_others &&
            overview.helping.length === 0 && (
              <p className="font-lato text-text-muted text-sm">
                {t("adultsOnly")}
              </p>
            )}
        </div>
      )}
    </div>
  );
}
