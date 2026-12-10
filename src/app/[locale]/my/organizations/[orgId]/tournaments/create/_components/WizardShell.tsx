"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { useState } from "react";
import { WIZARD_STEPS, useTournamentWizard } from "./TournamentWizardContext";
import { formFunders } from "./steps/PrizesStep";
import WizardProgressBar from "./WizardProgressBar";
import { toPersistedRestrictions } from "./restrictions";
import { toPersistedEntryFees } from "./entryFees";
import { toScheduleItems } from "./schedule";
import { toInstantInTimeZone } from "@/lib/tournaments/datetime";
import { timeZoneForRegion } from "@/lib/tournaments/venues";
import { lockedFields } from "@/lib/tournaments/edit-policy";
import BasicInfoStep from "./steps/BasicInfoStep";
import FormatStep from "./steps/FormatStep";
import FeesStep from "./steps/FeesStep";
import PrizesStep from "./steps/PrizesStep";
import PayoutStep from "./steps/PayoutStep";
import ReviewStep from "./steps/ReviewStep";

const STEP_COMPONENTS = [
  BasicInfoStep,
  FormatStep,
  FeesStep,
  PrizesStep,
  PayoutStep,
  ReviewStep,
];

interface WizardShellProps {
  orgId: string;
  orgName: string;
  title?: string;
  redirectPath?: string;
  mode?: "create" | "edit";
  /**
   * The stored status of the tournament being edited. Only meaningful in edit
   * mode: a draft opened for editing still has to be publishable, while a live
   * tournament can only have its changes saved.
   */
  status?: string;
}

export default function WizardShell({
  orgId,
  orgName,
  title,
  redirectPath,
  mode = "create",
  status,
}: WizardShellProps) {
  const router = useRouter();
  const t = useTranslations("Wizard");
  const {
    currentStepIndex,
    goBack,
    triggerStepHandler,
    basicInfoData,
    formatData,
    feesData,
    prizesData,
    payoutData,
    setPayoutData,
    canNominate,
    editStage,
    isLocked,
    tournamentId,
    setTournamentId,
    clearWizardStorage,
    isHydrated,
  } = useTournamentWizard();
  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  // One banner for both buttons: a save and a publish fail the same way, and the
  // organizer only ever has one of them in flight.
  const [formError, setFormError] = useState<string | null>(null);
  const isFirstStep = currentStepIndex === 0;
  const isLastStep = currentStepIndex === WIZARD_STEPS.length - 1;
  // Editing a draft is how an organizer gets back to one they saved earlier, so
  // it has to end in Publish just like creating does — otherwise a saved draft
  // can never go live. Only a tournament that is already published ends in
  // Save Changes.
  const canPublish = mode === "create" || status === "draft";

  const StepContent = STEP_COMPONENTS[currentStepIndex];
  // Shown on every step while anything is locked, so a disabled field is
  // never a mystery.
  const editLockReason =
    lockedFields(editStage).length > 0 &&
    (editStage === "paid" ||
      editStage === "ongoing" ||
      editStage === "completed" ||
      editStage === "cancelled")
      ? t(`lockReason.${editStage}`)
      : null;

  function buildDraftBody(): Record<string, unknown> {
    // Everything dated in the wizard is dated at the venue, so the venue's
    // timezone is what turns the organizer's wall-clock entries into instants.
    // It is derived from where the venue is, not asked for separately, and the
    // API derives it again from the same two fields — sending it would only
    // create a value the server has to decide whether to trust.
    const timeZone = timeZoneForRegion(
      basicInfoData.venueCountry,
      basicInfoData.venueState,
    );
    const entryFees = toPersistedEntryFees(feesData, timeZone);

    // Funding is persisted as a nested object (matching PrizesJson) rather than
    // flat columns, and omitted entirely when the source hasn't been chosen —
    // an absent `funding` is what publish validation reports on.
    const funding = (source: string, funderName: string) =>
      source ? { source, funder_name: funderName.trim() } : undefined;

    const prizes =
      prizesData.categories.length > 0 || prizesData.specialPrizes.length > 0
        ? {
            categories: prizesData.categories.map((cat) => ({
              name: cat.name,
              funding: funding(cat.fundingSource, cat.funderName),
              entries: cat.prizes.map((p) => ({
                place: p.placement,
                amount_cents:
                  p.amount === "" ? 0 : Math.round(Number(p.amount) * 100),
              })),
            })),
            special: prizesData.specialPrizes.map((sp) => ({
              name: sp.name,
              funding: funding(sp.fundingSource, sp.funderName),
              amount_cents:
                sp.amount === "" ? 0 : Math.round(Number(sp.amount) * 100),
            })),
            distribution: prizesData.distribution,
          }
        : undefined;

    const body: Record<string, unknown> = {
      name: basicInfoData.name,
      description: basicInfoData.description || undefined,
      venue_name: basicInfoData.venueName || undefined,
      venue_state: basicInfoData.venueState || undefined,
      venue_address: basicInfoData.venueAddress || undefined,
      venue_country: basicInfoData.venueCountry || undefined,
    };

    if (
      formatData.formatType ||
      formatData.system ||
      formatData.rounds !== ""
    ) {
      body.format = {
        type: formatData.formatType,
        system: formatData.system,
        rounds: formatData.rounds === "" ? 0 : formatData.rounds,
      };
    }

    if (formatData.baseTime !== "") {
      body.time_control = {
        base_minutes: formatData.baseTime,
        increment_seconds:
          formatData.increment === "" ? 0 : formatData.increment,
        delay_seconds: formatData.delay === "" ? 0 : formatData.delay,
      };
    }

    if (formatData.startDate) body.start_date = formatData.startDate;
    if (formatData.endDate) body.end_date = formatData.endDate;
    if (formatData.registrationDeadline)
      // The deadline input is a wall-clock time with no zone; sent bare it
      // would be read in the database's zone rather than the venue's.
      body.registration_deadline = toInstantInTimeZone(
        formatData.registrationDeadline,
        timeZone,
      );
    if (formatData.maxParticipants !== "")
      body.max_participants = formatData.maxParticipants;

    body.is_fide_rated = formatData.fideRated;
    body.is_mcf_rated = formatData.mcfRated;

    if (formatData.restrictions.length > 0) {
      body.restrictions = toPersistedRestrictions(formatData.restrictions);
    }

    body.entry_fees = entryFees;
    if (prizes) body.prizes = prizes;

    // Locked fields are left out rather than resent. The route would accept
    // an unchanged value, but "unchanged" means byte-for-byte after a round
    // trip through the wizard's state, and not sending them can't go wrong.
    for (const field of lockedFields(editStage)) delete body[field];

    return body;
  }

  /**
   * The readable message behind a failed response. The API answers with
   * `{ error: { message, details? } }`; `details` is the per-field list the
   * publish validator and the edit freeze return, and is worth showing whole.
   */
  async function errorMessageFrom(
    res: Response,
    fallback: string,
  ): Promise<string> {
    try {
      const json = (await res.json()) as {
        error?: { message?: string; details?: string[] };
      };
      const details = json.error?.details;
      // A 409's details are the locked field names, for API clients; its
      // message already says what is locked and why.
      if (res.status !== 409 && details && details.length > 1) {
        return details.join(" · ");
      }
      return json.error?.message ?? fallback;
    } catch {
      return fallback;
    }
  }

  type SaveResult = { ok: true; id: string } | { ok: false; message: string };

  async function saveDraftToApi(): Promise<SaveResult> {
    const body = buildDraftBody();

    // Once a tournament has started, the description may be all that's left
    // to send. With nothing editable changed there's nothing to save, and the
    // route would answer an empty patch with a 400.
    // (An undefined value is dropped by JSON.stringify, so it's nothing too.)
    if (tournamentId && Object.values(body).every((v) => v === undefined)) {
      return { ok: true, id: tournamentId };
    }

    if (tournamentId) {
      const res = await fetch(
        `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        return {
          ok: false,
          message: await errorMessageFrom(res, t("saveChangesFailed")),
        };
      }
      return { ok: true, id: tournamentId };
    }

    const res = await fetch(`/api/v1/organizations/${orgId}/tournaments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      return {
        ok: false,
        message: await errorMessageFrom(res, t("saveFailed")),
      };
    }
    const json = (await res.json()) as { data: { id: string } };
    return { ok: true, id: json.data.id };
  }

  /**
   * Sends the nomination, if it changed. Separate from the tournament body because
   * it takes payout.request, which org admins editing a tournament don't hold.
   */
  async function syncBeneficiary(id: string): Promise<SaveResult> {
    const chosen = payoutData.beneficiaryOrgId;
    if (
      !canNominate ||
      isLocked("beneficiary") ||
      chosen === payoutData.savedBeneficiaryOrgId
    ) {
      return { ok: true, id };
    }

    const res = await fetch(
      `/api/v1/organizations/${orgId}/tournaments/${id}/beneficiary`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ beneficiary_organization_id: chosen }),
      },
    );
    if (!res.ok) {
      return {
        ok: false,
        message: await errorMessageFrom(res, t("nominationFailed")),
      };
    }
    setPayoutData((prev) => ({
      ...prev,
      savedBeneficiaryOrgId: chosen,
      accepted: false,
    }));
    return { ok: true, id };
  }

  /**
   * Saves where each funder's payment link goes. Its own private route, never
   * part of the tournament body: the prizes are public once listed, sponsors'
   * addresses aren't. Only a platform-distributed pool keeps any; switching to
   * paying the winners yourself clears them.
   */
  async function syncFunderContacts(id: string): Promise<SaveResult> {
    if (isLocked("prizes")) return { ok: true, id };
    const emails = prizesData.funderEmails ?? {};
    const contacts =
      prizesData.distribution === "platform"
        ? formFunders(prizesData)
            .map((f) => ({
              funder_name: f.name,
              funder_email: (emails[f.key] ?? "").trim(),
            }))
            .filter((c) => c.funder_email)
        : [];

    const res = await fetch(
      `/api/v1/organizations/${orgId}/tournaments/${id}/prize-funder-contacts`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contacts }),
      },
    );
    if (!res.ok) {
      return {
        ok: false,
        message: await errorMessageFrom(res, t("fundersFailed")),
      };
    }
    return { ok: true, id };
  }

  // Remembers the id before nominating: if the nomination fails on a new tournament,
  // the next attempt must update that tournament rather than create a second one.
  async function syncSchedule(id: string): Promise<SaveResult> {
    if (isLocked("schedule")) return { ok: true, id };
    const timeZone = timeZoneForRegion(
      basicInfoData.venueCountry,
      basicInfoData.venueState,
    );
    const res = await fetch(
      `/api/v1/organizations/${orgId}/tournaments/${id}/schedule`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: toScheduleItems(formatData.schedule ?? [], timeZone),
        }),
      },
    );
    if (!res.ok) {
      return {
        ok: false,
        message: await errorMessageFrom(res, t("scheduleFailed")),
      };
    }
    return { ok: true, id };
  }

  async function saveAll(): Promise<SaveResult> {
    const saved = await saveDraftToApi();
    if (!saved.ok) return saved;
    setTournamentId(saved.id);
    const contacts = await syncFunderContacts(saved.id);
    if (!contacts.ok) return contacts;
    const schedule = await syncSchedule(saved.id);
    if (!schedule.ok) return schedule;
    return syncBeneficiary(saved.id);
  }

  const afterSaveRedirect = redirectPath ?? `/my/organizations/${orgId}`;

  // A rejected save must leave the organizer on the wizard with their edits
  // intact: clearing storage and redirecting anyway is what made a 409 from the
  // edit freeze indistinguishable from success.
  async function handleSaveDraft() {
    setFormError(null);
    if (!basicInfoData.name.trim()) {
      clearWizardStorage();
      router.push(afterSaveRedirect);
      return;
    }
    setIsSaving(true);
    try {
      const result = await saveAll();
      if (!result.ok) {
        setFormError(result.message);
        return;
      }
      clearWizardStorage();
      router.push(afterSaveRedirect);
    } finally {
      setIsSaving(false);
    }
  }

  async function handlePublish() {
    setFormError(null);
    setIsPublishing(true);
    try {
      if (!basicInfoData.name.trim()) {
        router.push(afterSaveRedirect);
        return;
      }
      const saved = await saveAll();
      if (!saved.ok) {
        setFormError(saved.message);
        return;
      }
      const res = await fetch(
        `/api/v1/organizations/${orgId}/tournaments/${saved.id}/publish`,
        { method: "POST" },
      );
      if (!res.ok) {
        setFormError(await errorMessageFrom(res, t("publishFailed")));
        return;
      }
      clearWizardStorage();
      router.push(afterSaveRedirect);
    } finally {
      setIsPublishing(false);
    }
  }

  // Leaving without saving. The edits live in sessionStorage, so walking away
  // isn't enough: the next visit to this tournament's edit page would restore
  // them over what is actually saved.
  function handleCancel() {
    clearWizardStorage();
    router.push(afterSaveRedirect);
  }

  async function handleNext() {
    await triggerStepHandler(currentStepIndex);
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="mb-5">
        <p className="font-lato text-text-muted mb-1 text-xs tracking-widest uppercase">
          {orgName}
        </p>
        <h1 className="font-cinzel text-text-primary text-xl font-bold tracking-wide">
          {title ?? t("createTitle")}
        </h1>
      </div>

      <div className="card overflow-hidden">
        <WizardProgressBar />

        {editLockReason && (
          <div className="bg-warning/10 border-warning/30 mx-6 mt-6 rounded-md border px-4 py-3 sm:mx-8">
            <p className="font-lato text-text-secondary text-xs leading-relaxed">
              {editLockReason}
            </p>
          </div>
        )}

        {/* Steps seed their local form state from the context on mount, so they
            must not mount until the context has restored sessionStorage. */}
        <div className="px-6 py-7 sm:px-8">{isHydrated && <StepContent />}</div>

        {formError && (
          <div
            role="alert"
            className="mx-6 mt-4 mb-0 rounded-md border border-red-400 bg-red-50 px-4 py-3 sm:mx-8"
          >
            <p className="font-lato text-xs text-red-700">{formError}</p>
          </div>
        )}

        <div className="border-border bg-bg-raised flex items-center justify-between border-t px-6 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className={`font-cinzel border-border text-text-secondary hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 ${
                isFirstStep ? (mode === "edit" ? "hidden" : "invisible") : ""
              }`}
              onClick={goBack}
              aria-hidden={isFirstStep}
            >
              {t("back")}
            </button>

            {/* Only when editing: a new tournament's wizard is meant to
                survive leaving, and Save Draft already exits it. */}
            {mode === "edit" && (
              <button
                type="button"
                className="font-cinzel text-text-muted hover:text-text-primary cursor-pointer bg-transparent px-2 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={handleCancel}
                disabled={isSaving || isPublishing}
              >
                {t("cancel")}
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            {/* A published tournament has no draft to save to: this button
                writes straight to the live tournament, so it says so. On the
                last step the primary button already reads Save Changes, and a
                second identical button would only be noise. */}
            {!(isLastStep && !canPublish) && (
              <button
                type="button"
                className="font-cinzel border-border text-text-secondary hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={handleSaveDraft}
                disabled={isSaving}
              >
                {isSaving
                  ? t("saving")
                  : canPublish
                    ? t("saveDraft")
                    : t("saveChanges")}
              </button>
            )}

            {isLastStep && !canPublish ? (
              <button
                type="button"
                className="font-cinzel text-bg-base cursor-pointer rounded-md border-0 px-5 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  background:
                    "linear-gradient(135deg, var(--color-gold-bright), var(--color-gold-deep))",
                }}
                onClick={handleSaveDraft}
                disabled={isSaving}
              >
                {isSaving ? t("saving") : t("saveChanges")}
              </button>
            ) : isLastStep ? (
              <button
                type="button"
                className="font-cinzel text-bg-base cursor-pointer rounded-md border-0 px-5 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  background:
                    "linear-gradient(135deg, var(--color-gold-bright), var(--color-gold-deep))",
                }}
                onClick={handlePublish}
                disabled={isPublishing || isSaving}
              >
                {isPublishing ? t("publishing") : t("publish")}
              </button>
            ) : (
              <button
                type="button"
                className="font-cinzel text-bg-base cursor-pointer rounded-md border-0 px-5 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 hover:opacity-90"
                style={{
                  background:
                    "linear-gradient(135deg, var(--color-gold-bright), var(--color-gold-deep))",
                }}
                onClick={handleNext}
              >
                {t("next")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
