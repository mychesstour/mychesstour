import { describe, expect, it } from "vitest";
import { isPubliclyListed, PAST_WINDOW_DAYS } from "../listing";

describe("isPubliclyListed", () => {
  const today = "2026-12-09";

  it.each([
    ["an upcoming tournament", "2027-01-15"],
    ["one ending today", "2026-12-09"],
    ["one that ended yesterday", "2026-12-08"],
    [`one that ended exactly ${PAST_WINDOW_DAYS} days ago`, "2026-11-09"],
  ])("lists %s", (_label, endDate) => {
    expect(isPubliclyListed(endDate, today)).toBe(true);
  });

  it(`drops one that ended ${PAST_WINDOW_DAYS + 1} days ago`, () => {
    expect(isPubliclyListed("2026-11-08", today)).toBe(false);
  });
});
