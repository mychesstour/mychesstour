import { describe, expect, it } from "vitest";
import { hasDates, hasDeadline } from "../scheduled";

describe("hasDates", () => {
  it("needs both dates", () => {
    expect(hasDates({ start_date: "2027-01-02", end_date: "2027-01-03" })).toBe(
      true,
    );
    expect(hasDates({ start_date: "2027-01-02", end_date: null })).toBe(false);
    expect(hasDates({ start_date: null, end_date: null })).toBe(false);
  });
});

describe("hasDeadline", () => {
  it("is false for a draft with no deadline yet", () => {
    expect(hasDeadline({ registration_deadline: "2027-01-01T00:00:00Z" })).toBe(
      true,
    );
    expect(hasDeadline({ registration_deadline: null })).toBe(false);
  });
});
