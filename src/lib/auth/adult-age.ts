import { getTodayInTimeZone } from "@/lib/tournaments/datetime";

const ADULT_AGE = 18;

export function isUnderAdultAge(
  dateOfBirth: string,
  today: string = getTodayInTimeZone("UTC"),
): boolean {
  const year = Number(today.slice(0, 4)) - ADULT_AGE;
  const adultBornOnOrBefore = `${String(year).padStart(4, "0")}${today.slice(4)}`;
  return dateOfBirth > adultBornOnOrBefore;
}
