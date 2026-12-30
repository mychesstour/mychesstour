import { importsRatingList } from "@/lib/reference/national-ratings";
import type { NationalId, NationalIdChange } from "./ids";

export interface NationalIdDraft {
  key: number;
  country: string;
  national_id: string;
  added: boolean;
}

export interface NationalIdProblem {
  key: number;
  field: "country" | "duplicate" | "national_id";
}

export function draftsOf(saved: NationalId[]): NationalIdDraft[] {
  return saved
    .filter(({ verified }) => !verified)
    .map(({ country, national_id }, key) => ({
      key,
      country,
      national_id: String(national_id),
      added: false,
    }));
}

export function changeKey({ country, national_id }: NationalIdChange): string {
  return `${country}:${national_id}`;
}

export function readNationalIds(
  saved: NationalId[],
  drafts: NationalIdDraft[],
  unlisted: string[],
): { changes: NationalIdChange[]; problem: NationalIdProblem | null } {
  const changes: NationalIdChange[] = [];
  for (const { key, country, national_id, added } of drafts) {
    const text = national_id.trim();
    if (!added && !text) {
      changes.push({ country, national_id: null });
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
      return { changes: [], problem: { key, field: "national_id" } };
    const change = { country, national_id: Number(text) };
    const isSaved = saved.some(
      (each) =>
        each.country === country && each.national_id === change.national_id,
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

export function becomesFixed(change: NationalIdChange): boolean {
  return (
    change.national_id !== null &&
    !change.accept_unlisted &&
    importsRatingList(change.country)
  );
}

export function applyChanges(
  saved: NationalId[],
  changes: NationalIdChange[],
): NationalId[] {
  const kept = saved.filter(
    ({ country }) => !changes.some((change) => change.country === country),
  );
  const written = changes.flatMap((change): NationalId[] =>
    change.national_id === null
      ? []
      : [
          {
            country: change.country,
            national_id: change.national_id,
            verified: becomesFixed(change),
            rating: null,
          },
        ],
  );
  return [...kept, ...written].sort((a, b) =>
    a.country.localeCompare(b.country),
  );
}
