"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useTournamentWizard } from "../TournamentWizardContext";

interface OrgResult {
  id: string;
  name: string;
}

const SEARCH_DEBOUNCE_MS = 250;

/**
 * Optionally nominates another approved organization to receive this tournament's
 * payout. The nomination is sent when the wizard saves (WizardShell) and redirects
 * nothing until the nominee accepts it.
 */
export default function PayoutStep() {
  const { payoutData, setPayoutData, canNominate, orgId, editStage, isLocked } =
    useTournamentWizard();
  const t = useTranslations("Wizard.payout");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<OrgResult[]>([]);
  const [searchError, setSearchError] = useState(false);

  const chosenId = payoutData.beneficiaryOrgId;
  // From the stage, never from saved wizard state: a session saved before the
  // first payment (or the start date) must not reopen with this unlocked.
  const locked = isLocked("beneficiary");
  const editable = canNominate && !locked;
  const isSaved = chosenId === payoutData.savedBeneficiaryOrgId;

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/organizations/search?q=${encodeURIComponent(q)}`,
          { signal: controller.signal },
        );
        if (!res.ok) throw new Error("search failed");
        const json = (await res.json()) as { data: OrgResult[] };
        setResults(json.data.filter((o) => o.id !== orgId));
        setSearchError(false);
      } catch {
        if (!controller.signal.aborted) {
          setSearchError(true);
        }
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, orgId]);

  function choose(org: OrgResult) {
    setPayoutData((prev) => ({
      ...prev,
      beneficiaryOrgId: org.id,
      beneficiaryOrgName: org.name,
    }));
    setQuery("");
    setResults([]);
  }

  function clear() {
    setPayoutData((prev) => ({
      ...prev,
      beneficiaryOrgId: null,
      beneficiaryOrgName: "",
    }));
  }

  const showResults = query.trim().length >= 2;

  return (
    <div>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">{t("intro")}</p>

      {chosenId ? (
        <div className="border-border bg-bg-base mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
          <div className="min-w-0">
            <p className="font-lato text-text-primary text-sm font-semibold">
              {payoutData.beneficiaryOrgName || t("nominatedOrg")}
            </p>
            <p className="font-lato text-text-muted mt-0.5 text-xs">
              {!isSaved
                ? t("willNominate")
                : payoutData.accepted
                  ? t("accepted")
                  : t("waiting")}
            </p>
          </div>
          {editable && (
            <button
              type="button"
              onClick={clear}
              className="font-lato border-border text-text-muted hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-3 py-1 text-xs transition duration-200"
            >
              {t("remove")}
            </button>
          )}
        </div>
      ) : (
        <p className="font-lato text-text-secondary mb-4 text-sm">
          {t("none")}
        </p>
      )}

      {editable && !chosenId && (
        <div className="mb-4">
          <label
            htmlFor="beneficiary-search"
            className="font-lato text-text-secondary mb-1 block text-xs font-semibold"
          >
            {t("search")}
          </label>
          <input
            id="beneficiary-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            autoComplete="off"
            className="font-lato bg-bg-base border-border text-text-primary placeholder:text-text-muted focus:border-gold-bright w-full rounded-lg border px-3 py-2 text-sm focus:outline-none"
          />
          {searchError && (
            <p className="font-lato text-danger mt-2 text-xs">
              {t("searchFailed")}
            </p>
          )}
          {showResults && results.length > 0 && (
            <ul className="border-border bg-bg-base mt-2 overflow-hidden rounded-lg border">
              {results.map((org) => (
                <li key={org.id} className="border-border border-b last:border-b-0">
                  <button
                    type="button"
                    onClick={() => choose(org)}
                    className="font-lato text-text-primary hover:bg-bg-raised w-full cursor-pointer bg-transparent px-3 py-2 text-left text-sm transition-colors"
                  >
                    {org.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!canNominate && (
        <p className="font-lato text-text-muted text-xs">
          {t("ownerOnly")}
        </p>
      )}
      {canNominate && locked && (
        <p className="font-lato text-text-muted text-xs">
          {editStage === "paid" ? t("lockedPaid") : t("locked")}
        </p>
      )}

      <div className="bg-warning/10 border-warning/30 mt-4 rounded-md border p-3">
        <p className="font-lato text-text-secondary text-xs leading-relaxed">
          {t("warning")}
        </p>
      </div>
    </div>
  );
}
