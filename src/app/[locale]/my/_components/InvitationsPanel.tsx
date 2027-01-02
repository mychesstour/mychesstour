"use client";

import { useLocale, useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { localizePath } from "@/i18n/paths";
import { useState } from "react";
import type { InvitationView } from "@/services/organizations/invitations";

// The signed-in user's open organization invitations, at the top of their
// dashboard, so an invitation isn't only reachable through the email. Renders
// nothing when there are none.
export default function InvitationsPanel({
  invitations,
}: {
  invitations: InvitationView[];
}) {
  const locale = useLocale();
  const t = useTranslations("InvitationsPanel");
  const tCommon = useTranslations("Common");
  const tOrg = useTranslations("OrgInvitation");
  const [list, setList] = useState(invitations);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [declined, setDeclined] = useState<string | null>(null);

  if (list.length === 0 && !declined) return null;

  async function respond(invitation: InvitationView, action: "accept" | "decline") {
    setBusy(invitation.id);
    setDeclined(null);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[invitation.id];
      return next;
    });
    try {
      const res = await fetch(`/api/v1/me/invitations/${invitation.id}/${action}`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        setErrors((prev) => ({
          ...prev,
          [invitation.id]: json.error?.message ?? tCommon("somethingWentWrong"),
        }));
        setBusy(null);
        return;
      }
      if (action === "accept") {
        window.location.assign(
          localizePath(
            `/my/organizations/${json.data.organization_id}`,
            locale,
          ),
        );
        return;
      }
      setList((prev) => prev.filter((i) => i.id !== invitation.id));
      setDeclined(invitation.organization.name);
      setBusy(null);
    } catch {
      setErrors((prev) => ({
        ...prev,
        [invitation.id]: tCommon("networkError"),
      }));
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="invitations-heading">
      <h2
        id="invitations-heading"
        className="font-cinzel text-gold-muted mb-3 text-xs font-bold tracking-widest uppercase"
      >
        {t("heading")}
      </h2>

      {declined && (
        <p role="status" className="font-lato text-text-muted mb-3 text-xs">
          {t("declined", { org: declined })}
        </p>
      )}

      <div className="flex flex-col gap-3">
        {list.map((invitation) => {
          const expiry =
            invitation.daysLeft <= 1
              ? t("expiresSoon")
              : t("expiresIn", { days: invitation.daysLeft });
          const isBusy = busy === invitation.id;
          return (
            <Card
              key={invitation.id}
              className="flex-row flex-wrap items-center gap-4 px-5 py-4"
            >
              <div className="min-w-0 flex-1">
                <p className="font-lato text-text-primary text-sm">
                  {t.rich("invited", {
                    inviter: invitation.inviterName ?? tOrg("someone"),
                    org: invitation.organization.name,
                    role: invitation.role,
                    strong: (chunks) => <strong>{chunks}</strong>,
                  })}
                </p>
                <p className="font-lato text-text-disabled mt-0.5 text-xs">{expiry}</p>
                {errors[invitation.id] && (
                  <p role="alert" className="font-lato mt-1 text-xs text-red-400">
                    {errors[invitation.id]}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => respond(invitation, "accept")}
                  disabled={busy !== null}
                  className="font-cinzel bg-gold-ghost border-gold-dim text-gold-bright hover:bg-gold-dim hover:text-bg-base rounded-md border px-3 py-1.5 text-xs font-bold tracking-widest uppercase transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {isBusy ? t("working") : t("accept")}
                </button>
                <button
                  type="button"
                  onClick={() => respond(invitation, "decline")}
                  disabled={busy !== null}
                  className="font-lato rounded-md border border-red-900/40 px-3 py-1.5 text-xs text-red-400 transition-colors duration-150 hover:border-red-400/60 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t("decline")}
                </button>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
