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
    <div className="flex flex-col gap-4">
      {groupScheduleByDay(items).map((day) => (
        <div key={day.date}>
          <h3 className="font-cinzel text-text-muted mb-1.5 text-xs font-semibold tracking-widest uppercase">
            {formatCalendarDate(day.date, DAY_HEADING, locale)}
          </h3>
          <ul className="flex flex-col gap-1">
            {day.items.map((item) => (
              <li
                key={`${item.starts_at}-${item.title}`}
                className="font-lato text-text-body flex gap-3 text-sm"
              >
                <span className="text-text-muted w-36 shrink-0 tabular-nums">
                  {item.ends_at === item.starts_at
                    ? time(item.starts_at)
                    : `${time(item.starts_at)} – ${time(item.ends_at)}`}
                </span>
                <span>{item.title}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="font-lato text-text-muted text-xs">
        {t("scheduleZone", { zone: timeZoneAbbreviation(timeZone) })}
      </p>
    </div>
  );
}
