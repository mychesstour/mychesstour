import { importsRatingList } from "@/lib/reference/national-ratings";
import type { NationalRatingId, NationalRatingIdChange } from "./ids";

export interface NationalRatingIdDraft {
  key: number;
  country: string;
  national_rating_id: string;
  added: boolean;
}

export interface NationalRatingIdProblem {
  key: number;
  field: "country" | "duplicate" | "national_rating_id";
}

export function draftsOf(saved: NationalRatingId[]): NationalRatingIdDraft[] {
  return saved
    .filter(({ verified }) => !verified)
    .map(({ country, national_rating_id }, key) => ({
      key,
      country,
      national_rating_id: String(national_rating_id),
      added: false,
    }));
}

export function changeKey({
  country,
  national_rating_id,
}: NationalRatingIdChange): string {
  return `${country}:${national_rating_id}`;
}

export function readNationalRatingIds(
  saved: NationalRatingId[],
  drafts: NationalRatingIdDraft[],
  unlisted: string[],
): {
  changes: NationalRatingIdChange[];
  problem: NationalRatingIdProblem | null;
} {
  const changes: NationalRatingIdChange[] = [];
  for (const { key, country, national_rating_id, added } of drafts) {
    const text = national_rating_id.trim();
    if (!added && !text) {
      changes.push({ country, national_rating_id: null });
      continue;
    }
    if (added && !text && !country) continue;
    if (!country) return { changes: [], problem: { key, field: "country" } };
    const isDuplicate =
      added &&
      (saved.some((each) => each.country === country) ||
        drafts.some((each) => each.key < key && each.country === country));
    if (isDuplicate)
      return { changes: [], problem: { key, field: "duplicate" } };
    if (!/^\d{1,10}$/.test(text) || Number(text) === 0)
      return { changes: [], problem: { key, field: "national_rating_id" } };
    const change = { country, national_rating_id: Number(text) };
    const isSaved = saved.some(
      (each) =>
        each.country === country &&
        each.national_rating_id === change.national_rating_id,
    );
    if (isSaved) continue;
    changes.push(
      unlisted.includes(changeKey(change))
        ? { ...change, accept_unlisted: true }
        : change,
    );
  }
  return { changes, problem: null };
}

export function becomesFixed(change: NationalRatingIdChange): boolean {
  return (
    change.national_rating_id !== null &&
    !change.accept_unlisted &&
    importsRatingList(change.country)
  );
}

export function applyChanges(
  saved: NationalRatingId[],
  changes: NationalRatingIdChange[],
): NationalRatingId[] {
  const kept = saved.filter(
    ({ country }) => !changes.some((change) => change.country === country),
  );
  const written = changes.flatMap((change): NationalRatingId[] =>
    change.national_rating_id === null
      ? []
      : [
          {
            country: change.country,
            national_rating_id: change.national_rating_id,
            verified: becomesFixed(change),
            rating: null,
          },
        ],
  );
  return [...kept, ...written].sort((a, b) =>
    a.country.localeCompare(b.country),
  );
}
