import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REJECTED_DOCUMENT_DAYS,
  rejectedDocumentsDeletedAt,
} from "../document-retention";

describe("rejectedDocumentsDeletedAt", () => {
  it("is 30 days after the review", () => {
    expect(rejectedDocumentsDeletedAt("2026-12-23T04:00:00+00:00")).toBe(
      "2027-01-22T04:00:00.000Z",
    );
  });

  it("uses the same period as the database purge", () => {
    const dir = join(process.cwd(), "supabase", "migrations");
    const sql = readdirSync(dir)
      .map((file) => readFileSync(join(dir, file), "utf8"))
      .find((text) =>
        text.includes("CREATE FUNCTION organization_documents_due_for_purge"),
      );
    expect(sql).toContain(
      `latest.reviewed_at + interval '${REJECTED_DOCUMENT_DAYS} days'`,
    );
  });
});
