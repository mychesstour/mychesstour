import type { AgeCounting } from "@/lib/tournaments/age-cutoff";
import { DEFAULT_LOCALE, intlLocale, type Locale } from "@/i18n/locales";
import {
  entryFeePeriod,
  entryFeePrice,
  type EntryFee,
  type EntryFeePeriod,
} from "@/lib/tournaments/entry-fees";

export function calculateAge(dob: Date, now: Date): number {
  let age = now.getFullYear() - dob.getFullYear();
  const monthDiff = now.getMonth() - dob.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) {
    age--;
  }
  return age;
}

export type AgeEligibility = "too_young" | "too_old" | null;

function wholeYearsOn(dateOfBirth: string, date: string): number {
  const [birthYear, birthMonth, birthDay] = dateOfBirth
    .slice(0, 10)
    .split("-")
    .map(Number);
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  const hadBirthday =
    month > birthMonth || (month === birthMonth && day >= birthDay);
  return year - birthYear - (hadBirthday ? 0 : 1);
}

export function checkAgeEligibility(
  dateOfBirth: string,
  counting: AgeCounting,
  minAge: number | null,
  maxAge: number | null,
): AgeEligibility {
  if (minAge != null && wholeYearsOn(dateOfBirth, counting.date) < minAge) {
    return "too_young";
  }
  if (
    maxAge != null &&
    wholeYearsOn(dateOfBirth, counting.maxAgeDate) >= maxAge
  ) {
    return "too_old";
  }
  return null;
}

/** The subset of a player profile eligibility checks judge a rating from. */
export interface RatedProfile {
  fide_standard_rating?: number | null;
  fide_rapid_rating?: number | null;
  fide_blitz_rating?: number | null;
  national_rating?: number | null;
}

/** Which rating list an eligibility check judges a player against. */
export interface RatingContext {
  /** The tournament's format type — "classical" | "rapid" | "blitz". */
  formatType: string;
  isFideRated: boolean;
  isMcfRated: boolean;
}

/** The FIDE rating list a tournament format is played under. */
export function ratingListForFormat(
  formatType: string,
): "standard" | "rapid" | "blitz" {
  return formatType === "blitz"
    ? "blitz"
    : formatType === "rapid"
      ? "rapid"
      : "standard";
}

/**
 * Names the rating a check reads, for messages telling a player which rating
 * they're missing — e.g. "FIDE standard", "national (MCF)".
 */
export function describeRatingList({
  formatType,
  isFideRated,
  isMcfRated,
}: RatingContext): string {
  if (isFideRated) return `FIDE ${ratingListForFormat(formatType)}`;
  if (isMcfRated) return "national (MCF)";
  return `FIDE ${ratingListForFormat(formatType)} or national`;
}

// The rating a player is judged on, taken from the list the tournament is
// actually rated under — never substituted from another one:
//
//   FIDE-rated → the FIDE list matching the format (classical → standard).
//   MCF-rated  → the national rating.
//
// A player without a rating on that list is unrated for this tournament, even if
// they hold one elsewhere: a classical FIDE event can't rank a player by their
// blitz or national rating. An event rated by neither federation has no list of
// its own to insist on, so it accepts whichever rating the player has (FIDE for
// the format first, then national) — that's the only case where both are read.
export function resolvePlayerRating(
  profile: RatedProfile | null | undefined,
  { formatType, isFideRated, isMcfRated }: RatingContext,
): number | null {
  const fide =
    profile?.[`fide_${ratingListForFormat(formatType)}_rating`] ?? null;
  const national = profile?.national_rating ?? null;

  if (isFideRated) return fide;
  if (isMcfRated) return national;
  return fide ?? national;
}

export function hasUncheckedRating(
  profile:
    | {
        national_rating_id: number | null;
        national_rating_verified: boolean;
      }
    | null
    | undefined,
  { isFideRated, isMcfRated }: RatingContext,
): boolean {
  return (
    isMcfRated &&
    !isFideRated &&
    profile?.national_rating_id != null &&
    !profile.national_rating_verified
  );
}

export type RatingEligibility = "below_min" | "above_max" | null;

// Rating eligibility for a fee tier or a tournament restriction. An unrated
// player cannot show they clear a floor, so a `min` blocks them; a `max` (an
// "under 1800" tier) still admits them — unrated players are exactly who those
// categories are for.
export function checkRatingEligibility(
  rating: number | null,
  ratingMin: number | null,
  ratingMax: number | null,
): RatingEligibility {
  if (ratingMin != null && (rating == null || rating < ratingMin))
    return "below_min";
  if (ratingMax != null && rating != null && rating > ratingMax)
    return "above_max";
  return null;
}

// Display RM formatting for tournament listings: renders a zero fee as "Free"
// and otherwise always shows two decimal places so cents are never truncated
// (e.g. RM0.10 stays "RM0.10", not "RM0"). See #359.
const FREE: Readonly<Record<Locale, string>> = { en: "Free", ms: "Percuma" };

export function formatRm(
  cents: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (cents === 0) return FREE[locale];
  return formatRmExact(cents, locale);
}

// Exact (sen-precision) RM formatting for checkout/payment summaries where the
// displayed amount must match what the player is actually charged. Always
// numeric (e.g. "RM0.00") — callers decide whether to show "Free" for a zero total.
export function formatRmExact(
  cents: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return `RM${(cents / 100).toLocaleString(intlLocale(locale), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function toTitleCase(s: string): string {
  return s.replace(/[_\s]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function feeTierName(tier: string): string {
  return tier === "oku" ? "OKU" : toTitleCase(tier);
}

/** One of a tournament's entry fees, at the price it costs now. */
export interface FeeRow {
  fee: EntryFee;
  amount_cents: number;
  period: EntryFeePeriod;
  /** Only some players qualify for it (title, rating or age). */
  restricted: boolean;
}

/** The entry fees at their price now, cheapest first. */
export function listFeeRows(
  fees: readonly EntryFee[] | null | undefined,
  now: Date,
): FeeRow[] {
  return (fees ?? [])
    .map((fee) => ({
      fee,
      amount_cents: entryFeePrice(fee, now),
      period: entryFeePeriod(fee, now),
      restricted: fee.tier !== "standard",
    }))
    .sort((a, b) => a.amount_cents - b.amount_cents || a.fee.id - b.fee.id);
}

export interface StartingFee {
  /** What anyone can register at right now; 0 renders as "Free". */
  amount_cents: number;
  /** The row that price comes from, or null when there are no valid fees. */
  row: FeeRow | null;
  /**
   * The cheapest open tier below that price that only some players qualify for
   * (e.g. "Age 0–12"), worth pointing out without leading with it.
   */
  cheaperRestricted: FeeRow | null;
}

/**
 * The "starting from" price: the lowest fee anyone can register at now. Fees
 * only some players qualify for don't count, since leading with an under-12
 * price misleads everyone else (#258). A cheaper one is reported separately.
 */
export function getStartingFee(
  fees: readonly EntryFee[] | null | undefined,
  now: Date,
): StartingFee {
  const rows = listFeeRows(fees, now);
  const row = rows.find((r) => !r.restricted) ?? null;
  const amount = row?.amount_cents ?? 0;
  const cheaperRestricted =
    row === null
      ? null
      : (rows.find((r) => r.restricted && r.amount_cents < amount) ?? null);
  return { amount_cents: amount, row, cheaperRestricted };
}

// Moved to src/lib so lib code (the edit policy) can use it; re-exported here
// for the pages that already import it from this module.
export { getTournamentDateState } from "@/lib/tournaments/datetime";

export interface Spots {
  total: number;
  left: number;
  ratio: number;
}

export function spotsOf(tournament: {
  max_participants: number | null;
  current_participants: number;
}): Spots | null {
  const { max_participants: total, current_participants } = tournament;
  if (total === null) return null;
  const left = Math.max(0, total - current_participants);
  return { total, left, ratio: total > 0 ? left / total : 0 };
}

export function paginate<T>(
  items: T[],
  page: number,
  pageSize: number,
): { items: T[]; page: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const start = (current - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page: current,
    pageCount,
  };
}
