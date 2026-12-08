"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { joinWaitlist } from "../_actions/joinWaitlist";
import { WAITLIST_ROLES } from "@/lib/waitlist-roles";

const initialState = { error: null, submitted: false };

export default function WaitlistForm() {
  const t = useTranslations("ComingSoon");
  const [state, formAction, pending] = useActionState(
    joinWaitlist,
    initialState,
  );
  const success = state.submitted && !pending;

  if (success) {
    return <p className="text-gold-bright text-sm font-light">{t("joined")}</p>;
  }

  return (
    <>
      <form action={formAction} className="flex w-full flex-col gap-4">
        <input
          type="email"
          name="email"
          required
          placeholder={t("emailPlaceholder")}
          aria-label={t("emailPlaceholder")}
          disabled={pending}
          className="input disabled:opacity-50"
          autoComplete="email"
        />
        <select
          name="user_type"
          aria-label={t("role")}
          required
          defaultValue=""
          disabled={pending}
          className="input disabled:opacity-50"
        >
          <option value="" disabled>
            {t("role")}
          </option>
          {WAITLIST_ROLES.map((role) => (
            <option key={role.value} value={role.value}>
              {t(`roles.${role.value}`)}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={pending}
          className="btn-primary disabled:opacity-50"
        >
          {pending ? t("joining") : t("join")}
        </button>
      </form>
      <p className="text--meta mt-2 sm:text-center">{t("noSpam")}</p>
      {state.error && (
        <p className="text-danger text-xs sm:text-center">{state.error}</p>
      )}
    </>
  );
}
