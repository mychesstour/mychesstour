"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { localizePath } from "@/i18n/paths";
import { useState } from "react";
import {
  rememberSignupReturnTo,
  SIGNUP_FORM_STORAGE_KEY,
} from "@/lib/auth/signup-storage";
import type { InvitationView } from "@/services/organizations/invitations";

interface Props {
  token: string;
  invitation: InvitationView | null;
  loadFailed: boolean;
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

export default function InvitationClient({
  token,
  invitation,
  loadFailed,
  viewerEmail,
}: Props) {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("OrgInvitation");
  const tInvite = useTranslations("Invite");
  const tCommon = useTranslations("Common");
  const strong = (chunks: React.ReactNode) => <strong>{chunks}</strong>;
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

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

  const org = invitation.organization;
  const invitedBy = invitation.inviterName ?? t("someone");
  const signedInAsInvitee =
    viewerEmail !== null &&
    viewerEmail.toLowerCase() === invitation.email.toLowerCase();
  const path = `/invitations/${token}`;

  if (declined || invitation.state === "declined") {
    return (
      <Card heading={tInvite("declinedTitle")}>
        <Message>{t.rich("declined", { org: org.name, strong })}</Message>
      </Card>
    );
  }

  if (invitation.state === "accepted") {
    return (
      <Card heading={tInvite("acceptedTitle")}>
        <Message>{t.rich("accepted", { org: org.name, strong })}</Message>
        {signedInAsInvitee && (
          <Link href={`/my/organizations/${org.id}`} className="btn-primary">
            {t("dashboard")}
          </Link>
        )}
      </Card>
    );
  }

  if (invitation.state === "revoked") {
    return (
      <Card heading={tInvite("revokedTitle")}>
        <Message>{t("revoked", { org: org.name })}</Message>
      </Card>
    );
  }

  if (invitation.state === "expired") {
    return (
      <Card heading={tInvite("expiredTitle")}>
        <Message>
          {t.rich("expired", { org: org.name, inviter: invitedBy, strong })}
        </Message>
      </Card>
    );
  }

  if (!org.available) {
    return (
      <Card heading={t("unavailableTitle")}>
        <Message>{t("unavailable", { org: org.name })}</Message>
      </Card>
    );
  }

  async function respond(action: "accept" | "decline") {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/v1/invitations/${token}/${action}`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error?.message ?? tCommon("somethingWentWrong"));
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
      setDeclined(true);
      setBusy(null);
    } catch {
      setError(tCommon("networkError"));
      setBusy(null);
    }
  }

  function createAccount() {
    // Seed signup the way login seeds the verify step: prefill the invited
    // address, and come back here once the account is verified.
    try {
      sessionStorage.setItem(
        SIGNUP_FORM_STORAGE_KEY,
        JSON.stringify({ email: invitation!.email }),
      );
    } catch {
      // Unavailable storage: they can still type the address themselves.
    }
    rememberSignupReturnTo(path);
    router.push("/auth/signup");
  }

  // daysLeft is computed on the server, so both renders show the same text.
  const expiry =
    invitation.daysLeft <= 1
      ? t("expiresSoon")
      : t("expiresIn", { days: invitation.daysLeft });

  return (
    <Card heading={t("heading")}>
      <Message>
        {t.rich("intro", {
          inviter: invitedBy,
          org: org.name,
          role: invitation.role,
          strong,
        })}
      </Message>
      <p className="font-lato text-text-muted mb-6 text-center text-xs">
        {tInvite("sentTo", { email: invitation.email, expiry })}
      </p>

      {error && (
        <div className="error-banner" role="alert">
          <span className="mt-px shrink-0 text-sm" aria-hidden="true">
            ⚠
          </span>
          <p className="error-text">{error}</p>
        </div>
      )}

      {viewerEmail !== null && !signedInAsInvitee && (
        <div className="info-banner" role="status">
          <p className="info-text">
            {t("signedInAs", { viewer: viewerEmail, email: invitation.email })}
          </p>
        </div>
      )}

      <div className="flex flex-col gap-3">
        {signedInAsInvitee && (
          <button
            type="button"
            className="btn-primary"
            disabled={busy !== null}
            aria-disabled={busy !== null}
            onClick={() => respond("accept")}
          >
            {busy === "accept" ? t("joining") : tInvite("accept")}
          </button>
        )}

        {viewerEmail === null && (
          <>
            <Link
              href={`/auth/login?redirectTo=${encodeURIComponent(path)}`}
              className="btn-primary"
            >
              {tInvite("logInToAccept")}
            </Link>
            <button type="button" className="btn-secondary" onClick={createAccount}>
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
