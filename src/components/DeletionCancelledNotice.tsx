"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

export function DeletionCancelledNotice() {
  const t = useTranslations("DeletionCancelled");
  const [closed, setClosed] = useState(false);

  if (closed) return null;

  function close() {
    setClosed(true);
    void fetch("/api/v1/me/deletion-notice", {
      method: "DELETE",
      keepalive: true,
    }).catch(() => undefined);
  }

  return (
    <div
      role="status"
      className="border-border bg-bg-raised flex items-start gap-4 border-b px-4 py-3"
    >
      <p className="font-lato text-text-secondary mx-auto max-w-6xl flex-1 text-sm">
        <strong className="text-text-primary">{t("title")}</strong> {t("body")}
      </p>
      <button
        type="button"
        onClick={close}
        aria-label={t("close")}
        className="text-text-muted hover:text-text-secondary shrink-0 text-lg leading-none transition-colors"
      >
        ×
      </button>
    </div>
  );
}
