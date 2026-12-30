"use client";

import { useTranslations } from "next-intl";
import { PROFILE_NUDGE_KEY } from "@/lib/nudges";
import Nudge from "./Nudge";

export default function ProfileNudge() {
  const t = useTranslations("Nudge");
  return (
    <Nudge
      storageKey={PROFILE_NUDGE_KEY}
      body={t("profileBody")}
      cta={t("profileCta")}
      href="/settings"
    />
  );
}
