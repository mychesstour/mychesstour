"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import type { DependentView } from "@/services/guardianship/dependents";
import AddDependentForm from "./AddDependentForm";
import DependentCard from "./DependentCard";
import {
  fetchDependents,
  useApiErrorText,
  type ApiResult,
  type CreatedDependent,
  type RevokeResult,
  type UpcomingRegistration,
} from "./dependents-api";

interface Notice {
  message: string;
  upcoming: UpcomingRegistration[];
}

export default function DependentsManager() {
  const t = useTranslations("Dependents");
  const locale = useLocale();
  const apiErrorText = useApiErrorText();
  const [dependents, setDependents] = useState<DependentView[] | null>(null);
  const [loadError, setLoadError] = useState<Extract<
    ApiResult<unknown>,
    { ok: false }
  > | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const apply = useCallback(
    (result: Awaited<ReturnType<typeof fetchDependents>>) => {
      if (result.ok) {
        setDependents(result.data);
        setLoadError(null);
      } else {
        setLoadError(result);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    fetchDependents().then((result) => {
      if (!cancelled) apply(result);
    });
    return () => {
      cancelled = true;
    };
  }, [apply]);

  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  const returnFocus = useRef(false);

  useEffect(() => {
    if (!adding && returnFocus.current) {
      returnFocus.current = false;
      addButtonRef.current?.focus();
    }
  }, [adding]);

  function handleAdded(created: CreatedDependent) {
    setAdding(false);
    setDependents((list) => [
      ...(list ?? []).filter((d) => d.id !== created.id),
      created,
    ]);
    setNotice({
      message: t(created.reactivated ? "reactivated" : "added", {
        name: `${created.first_name} ${created.last_name}`,
      }),
      upcoming: [],
    });
  }

  function handleUpdated(updated: DependentView) {
    setDependents((list) =>
      (list ?? []).map((d) => (d.id === updated.id ? updated : d)),
    );
  }

  function handleRemoved(removed: DependentView, result: RevokeResult) {
    setDependents((list) => (list ?? []).filter((d) => d.id !== removed.id));
    setNotice({
      message:
        result.warning ??
        t("removed", { name: `${removed.first_name} ${removed.last_name}` }),
      upcoming: result.upcoming_registrations,
    });
  }

  function cancelAdding() {
    returnFocus.current = true;
    setAdding(false);
  }

  return (
    <div className="flex flex-col gap-6">
      <div ref={noticeRef} tabIndex={-1} className="outline-none">
        <div role="status" aria-live="polite">
          {notice && (
            <div
              className={
                notice.upcoming.length > 0 ? "info-banner" : "success-banner"
              }
            >
              <div>
                <p
                  className={
                    notice.upcoming.length > 0 ? "info-text" : "success-text"
                  }
                >
                  {notice.message}
                </p>
                {notice.upcoming.length > 0 && (
                  <ul className="font-lato text-info mt-2 list-disc pl-5 text-sm">
                    {notice.upcoming.map((r) => (
                      <li key={r.registration_id}>
                        {t("upcomingItem", {
                          tournament: r.tournament_name,
                          date: formatCalendarDate(
                            r.start_date,
                            undefined,
                            locale,
                          ),
                        })}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {loadError && (
        <div className="error-banner" role="alert">
          <p className="error-text">
            {t("loadFailed", { error: apiErrorText(loadError) })}
          </p>
        </div>
      )}

      {!dependents && !loadError && (
        <p className="font-lato text-text-muted text-sm" role="status">
          {t("loading")}
        </p>
      )}

      {dependents && dependents.length === 0 && !adding && (
        <Card className="p-6">
          <p className="font-lato text-text-secondary text-sm">{t("empty")}</p>
        </Card>
      )}

      {dependents && dependents.length > 0 && (
        <ul className="flex flex-col gap-4" aria-label={t("listLabel")}>
          {dependents.map((dependent) => (
            <DependentCard
              key={dependent.id}
              dependent={dependent}
              onUpdated={handleUpdated}
              onRemoved={handleRemoved}
            />
          ))}
        </ul>
      )}

      {dependents && adding && (
        <AddDependentForm onAdded={handleAdded} onCancel={cancelAdding} />
      )}

      {dependents && !adding && (
        <button
          ref={addButtonRef}
          type="button"
          className="btn-primary px-6 sm:w-fit"
          onClick={() => {
            setNotice(null);
            setAdding(true);
          }}
        >
          {t("addButton")}
        </button>
      )}
    </div>
  );
}
