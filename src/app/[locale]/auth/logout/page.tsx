"use client";

import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import NavBar from "@/components/NavBar";
import { useEffect, useState } from "react";

export default function SignedOutPage() {
  const router = useRouter();
  const t = useTranslations("Auth.logout");
  const [seconds, setSeconds] = useState(10);

  useEffect(() => {
    if (seconds === 0) {
      router.push("/");
      return;
    }
    const timer = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds, router]);

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <div className="auth-page">
        <div className="centered-col">
          <div className="auth-card card text-center">
            <div
              className="confirm-icon text-gold-bright"
              role="img"
              aria-label={t("signedOutLabel")}
            >
              ♔
            </div>
            <h1 className="confirm-title">{t("title")}</h1>
            <p className="confirm-body">{t("body")}</p>
            <div className="session-info">
              <div className="session-row">
                <span className="session-key">{t("signedOut")}</span>
                <span className="session-val">{t("justNow")}</span>
              </div>
              <div className="session-row">
                <span className="session-key">{t("scope")}</span>
                <span className="session-val">{t("thisDevice")}</span>
              </div>
              <div className="session-row">
                <span className="session-key">{t("session")}</span>
                <span className="session-val">{t("cleared")}</span>
              </div>
            </div>
            <div className="confirm-actions">
              <Link href="/auth/login" className="btn-primary">
                {t("signBackIn")}
              </Link>
              <Link href="/" className="btn-secondary">
                {t("browse")}
              </Link>
            </div>
            <p className="confirm-body mt-4 mb-0 text-sm opacity-60">
              {t("redirecting", { seconds })}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
