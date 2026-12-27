"use client";

import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useState } from "react";
import {
  rememberSignupReturnTo,
  SIGNUP_FORM_STORAGE_KEY,
} from "@/lib/auth/signup-storage";

import type { HelperInvitationView } from "@/services/guardianship/helpers";

interface Props {
  token: string;
  invitation: HelperInvitationView | null;
  loadFailed: boolean;
  signedIn: boolean;
  viewerEmail: string | null;
}

function Card({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <div className="auth-page">
      <div className="centered-col">
        <div className="auth-card card card--featured">
          <div className="auth-card-header">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">{heading}</h1>
            <hr className="divider-gold" />
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <p className="font-lato text-text-secondary mb-4 text-center text-sm leading-relaxed">
      {children}
    </p>
  );
}

export default function HelperInvitationClient({
  token,
  invitation,
  loadFailed,
  signedIn,
  viewerEmail,
}: Props) {
  const router = useRouter();
  const t = useTranslations("HelperInvitation");
  const tInvite = useTranslations("Invite");
  const tCommon = useTranslations("Common");
  const tRelationship = useTranslations("HelperRelationship");
  const strong = (chunks: React.ReactNode) => <strong>{chunks}</strong>;
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"accepted" | "declined" | null>(null);
  const [agreed, setAgreed] = useState(false);

  if (loadFailed) {
    return (
      <Card heading={tCommon("errorTitle")}>
        <Message>{tInvite("loadFailed")}</Message>
      </Card>
    );
  }

  if (!invitation) {
    return (
      <Card heading={tInvite("notFoundTitle")}>
        <Message>{tInvite("notFound")}</Message>
      </Card>
    );
  }

  const player = invitation.playerName ?? t("thisPlayer");
  const role = tRelationship(invitation.relationship);

  if (outcome === "accepted") {
    return (
      <Card heading={t("nowHelperTitle")}>
        <Message>{t.rich("nowHelping", { player, role, strong })}</Message>
        <Link href="/settings" className="btn-primary">
          {t("goToSettings")}
        </Link>
      </Card>
    );
  }

  if (outcome === "declined" || invitation.state === "declined") {
    return (
      <Card heading={tInvite("declinedTitle")}>
        <Message>{t.rich("declined", { player, strong })}</Message>
      </Card>
    );
  }

  if (invitation.state === "accepted") {
    return (
      <Card heading={tInvite("acceptedTitle")}>
        <Message>{t("accepted")}</Message>
      </Card>
    );
  }

  if (invitation.state === "revoked") {
    return (
      <Card heading={tInvite("revokedTitle")}>
        <Message>{t("revoked", { player })}</Message>
      </Card>
    );
  }

  if (invitation.state === "expired") {
    return (
      <Card heading={tInvite("expiredTitle")}>
        <Message>{t("expired", { player })}</Message>
      </Card>
    );
  }

  async function respond(action: "accept" | "decline") {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/v1/helper-invitations/${token}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "accept" ? { accept_terms: true } : {}),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error?.message ?? tCommon("somethingWentWrong"));
        return;
      }
      setOutcome(action === "accept" ? "accepted" : "declined");
      router.refresh();
    } catch {
      setError(tCommon("networkError"));
    } finally {
      setBusy(null);
    }
  }

  function createAccount() {
    try {
      sessionStorage.setItem(
        SIGNUP_FORM_STORAGE_KEY,
        JSON.stringify({ email: invitation!.targetEmail }),
      );
    } catch {}
    rememberSignupReturnTo(`/helper-invitations/${token}`);
    router.push("/auth/signup");
  }

  const expiry =
    invitation.hoursLeft <= 1
      ? t("expiresSoon")
      : t("expiresIn", { hours: invitation.hoursLeft });
  const path = `/helper-invitations/${token}`;

  return (
    <Card heading={t("heading")}>
      <Message>{t.rich("intro", { player, role, strong })}</Message>
      <p className="font-lato text-text-muted mb-6 text-center text-xs">
        {tInvite("sentTo", { email: invitation.targetEmail, expiry })}
      </p>

      {error && (
        <div className="error-banner" role="alert">
          <span className="mt-px shrink-0 text-sm" aria-hidden="true">
            ⚠
          </span>
          <p className="error-text">{error}</p>
        </div>
      )}

      {signedIn && viewerEmail && (
        <p className="font-lato text-text-muted mb-4 text-center text-xs">
          {t("signedInAs", { viewer: viewerEmail })}
        </p>
      )}

      <div className="flex flex-col gap-3">
        {signedIn && (
          <>
            <label className="font-lato text-text-secondary flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              <span>
                {t.rich("agree", {
                  player,
                  terms: (chunks) => (
                    <Link href="/terms" className="underline" target="_blank">
                      {chunks}
                    </Link>
                  ),
                })}
              </span>
            </label>
            <button
              type="button"
              className="btn-primary"
              disabled={busy !== null || !agreed}
              aria-disabled={busy !== null || !agreed}
              onClick={() => respond("accept")}
            >
              {busy === "accept" ? t("accepting") : tInvite("accept")}
            </button>
          </>
        )}

        {!signedIn && (
          <>
            <Link
              href={`/auth/login?redirectTo=${encodeURIComponent(path)}`}
              className="btn-primary"
            >
              {tInvite("logInToAccept")}
            </Link>
            <button
              type="button"
              className="btn-secondary"
              onClick={createAccount}
            >
              {tInvite("createAccount")}
            </button>
          </>
        )}

        <button
          type="button"
          className="btn-danger"
          disabled={busy !== null}
          aria-disabled={busy !== null}
          onClick={() => respond("decline")}
        >
          {busy === "decline" ? tInvite("declining") : tInvite("decline")}
        </button>
      </div>
    </Card>
  );
}
