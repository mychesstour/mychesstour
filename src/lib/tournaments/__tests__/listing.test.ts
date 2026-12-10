import { describe, expect, it } from "vitest";
import {
  isArchived,
  isPubliclyListed,
  listedEndDateFloor,
  PAST_WINDOW_DAYS,
} from "../listing";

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

describe("isArchived", () => {
  const now = new Date("2026-12-09T04:00:00Z");

  it("archives a tournament from 31 venue-days after it ended", () => {
    expect(
      isArchived(
        { end_date: "2026-11-09", timezone: "Asia/Kuala_Lumpur" },
        now,
      ),
    ).toBe(false);
    expect(
      isArchived(
        { end_date: "2026-11-08", timezone: "Asia/Kuala_Lumpur" },
        now,
      ),
    ).toBe(true);
  });

  it("reads the day at the venue", () => {
    const lateUtc = new Date("2026-12-09T15:30:00Z");
    expect(
      isArchived(
        { end_date: "2026-11-09", timezone: "Asia/Jayapura" },
        lateUtc,
      ),
    ).toBe(true);
    expect(
      isArchived({ end_date: "2026-11-09", timezone: "Asia/Bangkok" }, lateUtc),
    ).toBe(false);
  });

  it("falls back to the platform zone for an unknown one", () => {
    expect(isArchived({ end_date: "2026-11-08", timezone: null }, now)).toBe(
      true,
    );
  });
});

describe("listedEndDateFloor", () => {
  it("is a day earlier than any venue's listing cutoff", () => {
    expect(listedEndDateFloor(new Date("2026-12-09T23:00:00Z"))).toBe(
      "2026-11-08",
    );
  });
});
