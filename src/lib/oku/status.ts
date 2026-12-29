import { coversOkuPrizes, type ConsentGrant } from "@/lib/reference/legal";

export type OkuStatus = "none" | "pending" | "verified" | "rejected";

export const OKU_VERIFICATION_SELECT =
  "oku:oku_verifications(status, review_note)";

export type OkuConsentRow = ConsentGrant & { id: number };

export function okuPrizeConsentOf(
  rows: readonly OkuConsentRow[] | null | undefined,
): boolean {
  const newest = (rows ?? []).reduce<OkuConsentRow | null>(
    (latest, row) => (latest && latest.id > row.id ? latest : row),
    null,
  );
  return coversOkuPrizes(newest);
}

export interface OkuVerificationRow {
  status: "pending" | "approved" | "rejected";
  review_note: string | null;
}

export function okuStatusOf(
  row: Pick<OkuVerificationRow, "status"> | null | undefined,
): OkuStatus {
  if (!row) return "none";
  return row.status === "approved" ? "verified" : row.status;
}

export function okuReviewNoteOf(
  row: OkuVerificationRow | null | undefined,
): string | null {
  return row?.status === "rejected" ? row.review_note : null;
}
