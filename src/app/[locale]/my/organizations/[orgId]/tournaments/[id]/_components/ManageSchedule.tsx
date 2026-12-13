"use client";

import { useTranslations } from "next-intl";
import ScheduleList from "@/app/[locale]/tournaments/_components/ScheduleList";
import {
  countItemsOutsideDates,
  type ScheduleItem,
} from "@/lib/tournaments/schedule";

export default function ManageSchedule({
  items,
  startDate,
  endDate,
  timeZone,
}: {
  items: ScheduleItem[];
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
}) {
  const t = useTranslations("OrgManage");
  const outside =
    startDate && endDate
      ? countItemsOutsideDates(items, { startDate, endDate, timeZone })
      : items.length;

  return (
    <div>
      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        {t("schedule")}
      </h2>
      {items.length === 0 ? (
        <p className="font-lato text-text-muted text-sm">{t("noSchedule")}</p>
      ) : (
        <div className="card flex flex-col gap-3 px-5 py-4">
          {outside > 0 && (
            <p role="alert" className="font-lato text-warning text-sm">
              {t("scheduleOutsideDates", { count: outside })}
            </p>
          )}
          <ScheduleList items={items} timeZone={timeZone} />
        </div>
      )}
    </div>
  );
}
