import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import {
  formatCalendarDate,
  formatInstantTime,
  timeZoneAbbreviation,
} from "@/lib/tournaments/datetime";
import {
  groupScheduleByDay,
  wallClock,
  type ScheduleItem,
} from "@/lib/tournaments/schedule";

const DAY_HEADING: Intl.DateTimeFormatOptions = {
  weekday: "long",
  day: "numeric",
  month: "short",
  year: "numeric",
};

const SUBGRID = "col-span-full grid grid-cols-subgrid";

export default function ScheduleList({
  items,
  timeZone,
}: {
  items: ScheduleItem[];
  timeZone: string;
}) {
  const t = useTranslations("TournamentDetail");
  const locale = useLocale() as Locale;
  const time = (value: string) => {
    const local = wallClock(value);
    return local ? formatInstantTime(`${local}Z`, "UTC", locale) : value;
  };

  return (
    <div className="grid grid-cols-[minmax(0,max-content)_auto] justify-start gap-x-6 gap-y-4">
      {groupScheduleByDay(items).map((day) => (
        <div key={day.date} className={SUBGRID}>
          <h3 className="font-cinzel text-text-muted col-span-full mb-1.5 text-xs font-semibold tracking-widest uppercase">
            {formatCalendarDate(day.date, DAY_HEADING, locale)}
          </h3>
          <ul className={`${SUBGRID} gap-y-1`}>
            {day.items.map((item) => (
              <li
                key={`${item.starts_at}-${item.title}`}
                className={`${SUBGRID} font-lato text-text-body text-sm`}
              >
                <span className="wrap-anywhere">{item.title}</span>
                <span className="text-text-muted whitespace-nowrap tabular-nums">
                  {item.ends_at === item.starts_at
                    ? time(item.starts_at)
                    : `${time(item.starts_at)} – ${time(item.ends_at)}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="font-lato text-text-muted col-span-full text-xs">
        {t("scheduleZone", { zone: timeZoneAbbreviation(timeZone) })}
      </p>
    </div>
  );
}
