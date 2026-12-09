import { describe, expect, it } from "vitest";
import { fundingDeadlineStage } from "../funding-deadline";

const T = {
  registrationDeadline: "2026-12-20T15:59:00Z",
  startDate: "2026-12-22",
  timeZone: "Asia/Kuala_Lumpur",
};

describe("fundingDeadlineStage", () => {
  it("is still collecting more than a week before the deadline", () => {
    expect(fundingDeadlineStage(T, new Date("2026-12-12T15:59:00Z"))).toBe(
      "collecting",
    );
  });

  it("is near from seven days before the deadline, at the venue", () => {
    expect(fundingDeadlineStage(T, new Date("2026-12-12T16:00:00Z"))).toBe(
      "deadline_near",
    );
    expect(fundingDeadlineStage(T, new Date("2026-12-20T15:58:00Z"))).toBe(
      "deadline_near",
    );
  });

  it("has passed once the deadline instant has", () => {
    expect(fundingDeadlineStage(T, new Date("2026-12-20T15:59:00Z"))).toBe(
      "deadline_passed",
    );
  });

  it("reaches the start when the venue's today is the start date", () => {
    expect(fundingDeadlineStage(T, new Date("2026-12-21T15:59:00Z"))).toBe(
      "deadline_passed",
    );
    expect(fundingDeadlineStage(T, new Date("2026-12-21T16:00:00Z"))).toBe(
      "start_reached",
    );
  });

  it("falls back to the default venue timezone", () => {
    expect(
      fundingDeadlineStage(
        { ...T, timeZone: null },
        new Date("2026-12-21T16:00:00Z"),
      ),
    ).toBe("start_reached");
  });
});
