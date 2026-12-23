const DAY_MS = 24 * 60 * 60 * 1000;

export const REJECTED_DOCUMENT_DAYS = 30;

export function rejectedDocumentsDeletedAt(reviewedAt: string): string {
  return new Date(
    Date.parse(reviewedAt) + REJECTED_DOCUMENT_DAYS * DAY_MS,
  ).toISOString();
}
