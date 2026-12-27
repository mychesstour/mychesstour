export type OkuStatus = "none" | "pending" | "verified" | "rejected";

export const OKU_VERIFICATION_SELECT =
  "oku:oku_verifications(status, review_note)";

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
