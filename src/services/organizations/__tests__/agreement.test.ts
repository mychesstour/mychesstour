import { describe, expect, it } from "vitest";
import { latestAgreement } from "../agreement";

describe("latestAgreement", () => {
  it("picks the newest version, whatever the order", () => {
    expect(
      latestAgreement([
        { version: "2026-12-09", accepted_at: "2026-12-10T00:00:00Z" },
        { version: "2025-01-01", accepted_at: "2025-01-02T00:00:00Z" },
      ]),
    ).toEqual({ version: "2026-12-09", accepted_at: "2026-12-10T00:00:00Z" });
  });

  it("is null when nothing was accepted", () => {
    expect(latestAgreement([])).toBeNull();
    expect(latestAgreement(null)).toBeNull();
  });
});
