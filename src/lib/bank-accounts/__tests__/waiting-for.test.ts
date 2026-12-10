import { describe, expect, it } from "vitest";
import { waitingFor } from "../waiting-for";

describe("waitingFor", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  it.each([
    ["2026-12-09T01:00:00Z", "less than a day"],
    ["2026-12-08T11:00:00Z", "1 day"],
    ["2026-11-29T12:00:00Z", "10 days"],
  ])("%s → %s", (createdAt, expected) => {
    expect(waitingFor(createdAt, now)).toBe(expected);
  });
});
