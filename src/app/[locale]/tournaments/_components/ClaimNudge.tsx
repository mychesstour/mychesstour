"use client";

import { useTranslations } from "next-intl";
import { CLAIM_NUDGE_KEY } from "@/lib/nudges";
import Nudge from "./Nudge";

export default function ClaimNudge() {
  const t = useTranslations("Nudge");
  return (
    <Nudge
      storageKey={CLAIM_NUDGE_KEY}
      body={t("claimBody")}
      cta={t("claimCta")}
      href="/settings/claim-profile"
    />
  );
}
