"use client";

import { useTranslations } from "next-intl";
import { useDismissed } from "@/lib/nudges";
import { Link } from "@/i18n/navigation";

interface Props {
  storageKey: string;
  body: string;
  cta: string;
  href: string;
}

export default function Nudge({ storageKey, body, cta, href }: Props) {
  const t = useTranslations("Nudge");
  const [dismissed, dismiss] = useDismissed(storageKey);

  if (dismissed) return null;

  return (
    <div className="card card--featured my-4 flex items-center gap-4 p-4">
      <p className="font-lato text-text-secondary flex-1 text-sm">
        {body}{" "}
        <Link
          href={href}
          className="text-gold-bright whitespace-nowrap hover:underline"
        >
          {cta}
        </Link>
      </p>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t("dismiss")}
        className="text-text-muted hover:text-text-secondary shrink-0 text-lg leading-none transition-colors"
      >
        ×
      </button>
    </div>
  );
}
