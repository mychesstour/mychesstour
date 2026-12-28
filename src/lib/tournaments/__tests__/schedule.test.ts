import { describe, expect, it } from "vitest";
import {
  countItemsOutsideDates,
  groupScheduleByDay,
  parseScheduleItems,
  sameSchedule,
  scheduleItemProblem,
  scheduleOverlaps,
  wallClock,
} from "../schedule";
import { formatInstantTime } from "../datetime";

const KL = "Asia/Kuala_Lumpur";
const DATES = { startDate: "2027-03-06", endDate: "2027-03-07" };
const item = (starts_at: string, ends_at: string, title = "Round 1") => ({
  title,
  starts_at,
  ends_at,
});

describe("wallClock", () => {
  it("reads the venue wall clock as written, seconds optional", () => {
    expect(wallClock("2027-03-06T09:00")).toBe("2027-03-06T09:00:00");
    expect(wallClock("2027-03-06 09:00:30")).toBe("2027-03-06T09:00:30");
  });

  it("ignores an offset, as the database does", () => {
    expect(wallClock("2027-03-06T09:00:00+08:00")).toBe("2027-03-06T09:00:00");
    expect(wallClock("2027-03-06T09:00:00Z")).toBe("2027-03-06T09:00:00");
  });

  it("refuses anything that isn't a date and time", () => {
    expect(wallClock("soon")).toBeNull();
    expect(wallClock("2027-13-40T09:00")).toBeNull();
  });
});

describe("scheduleItemProblem", () => {
  it("accepts an item inside the dates", () => {
    expect(
      scheduleItemProblem(
        item("2027-03-06T09:00:00", "2027-03-06T13:00:00"),
        DATES,
      ),
    ).toBeNull();
  });

  it("accepts the first and last minutes of the tournament", () => {
    expect(
      scheduleItemProblem(
        item("2027-03-06T00:00:00", "2027-03-08T00:00:00"),
        DATES,
      ),
    ).toBeNull();
  });

  it("compares wall clocks, whatever offset a client adds", () => {
    expect(
      scheduleItemProblem(
        item("2027-03-06T01:00:00Z", "2027-03-06T02:00:00Z"),
        DATES,
      ),
    ).toBeNull();
    expect(
      scheduleItemProblem(
        item("2027-03-05T23:00:00+08:00", "2027-03-06T01:00:00+08:00"),
        DATES,
      ),
    ).toBe("outside_dates");
  });

  it("refuses a blank or overlong title", () => {
    const at = ["2027-03-06T09:00:00", "2027-03-06T10:00:00"] as const;
    expect(scheduleItemProblem(item(...at, "  "), DATES)).toBe("title");
    expect(scheduleItemProblem(item(...at, "x".repeat(121)), DATES)).toBe(
      "title",
    );
  });

  it("refuses unreadable times and an end before the start", () => {
    expect(scheduleItemProblem(item("soon", "later"), DATES)).toBe("times");
    expect(
      scheduleItemProblem(
        item("2027-03-06T10:00:00", "2027-03-06T09:00:00"),
        DATES,
      ),
    ).toBe("order");
  });

  it("refuses an item past midnight closing the last day", () => {
    expect(
      scheduleItemProblem(
        item("2027-03-07T23:00:00", "2027-03-08T01:00:00"),
        DATES,
      ),
    ).toBe("outside_dates");
  });
});

describe("scheduleOverlaps", () => {
  const at = (from: string, to: string, title: string) =>
    item(`2027-03-06T${from}:00`, `2027-03-06T${to}:00`, title);

  it("finds an item that starts before an earlier one ends", () => {
    const first = at("10:00", "12:00", "Round 1");
    const second = at("11:00", "13:00", "Round 2");
    expect(scheduleOverlaps([second, first])).toEqual([
      { item: second, earlier: first },
    ]);
  });

  it("compares with the latest end so far, not only the item just before", () => {
    const long = at("09:00", "17:00", "All rounds");
    const lunch = at("12:00", "13:00", "Lunch");
    const talk = at("14:00", "15:00", "Talk");
    expect(scheduleOverlaps([long, lunch, talk])).toEqual([
      { item: lunch, earlier: long },
      { item: talk, earlier: long },
    ]);
  });

  it("allows back-to-back items and one that only marks a moment", () => {
    expect(
      scheduleOverlaps([
        at("10:00", "12:00", "Round 1"),
        at("12:00", "12:00", "Photo"),
        at("12:00", "14:00", "Round 2"),
      ]),
    ).toEqual([]);
  });
});

describe("parseScheduleItems", () => {
  it("trims titles and keeps the shape", () => {
    expect(
      parseScheduleItems([
        { title: " Round 1 ", starts_at: "a", ends_at: "b", extra: 1 },
      ]),
    ).toEqual([{ title: "Round 1", starts_at: "a", ends_at: "b" }]);
  });

  it("refuses a non-list, a malformed item and too many items", () => {
    expect(parseScheduleItems("nope")).toBe("invalid");
    expect(parseScheduleItems([null])).toBe("invalid");
    expect(
      parseScheduleItems([{ title: 1, starts_at: "a", ends_at: "b" }]),
    ).toBe("invalid");
    expect(
      parseScheduleItems(
        Array.from({ length: 51 }, () => ({
          title: "x",
          starts_at: "a",
          ends_at: "b",
        })),
      ),
    ).toBe("too_many");
  });
});

describe("sameSchedule", () => {
  const a = item("2027-03-06T09:00:00", "2027-03-06T10:00:00");
  const b = item("2027-03-07T09:00:00", "2027-03-07T10:00:00", "Round 2");

  it("ignores order, seconds and padding around a title", () => {
    expect(
      sameSchedule(
        [a, b],
        [b, item("2027-03-06T09:00", "2027-03-06T10:00", " Round 1 ")],
      ),
    ).toBe(true);
  });

  it("notices a time, a title or an item changing", () => {
    expect(sameSchedule([a], [{ ...a, title: "Round 9" }])).toBe(false);
    expect(sameSchedule([a], [{ ...a, ends_at: "2027-03-06T11:00:00" }])).toBe(
      false,
    );
    expect(sameSchedule([a, b], [a])).toBe(false);
  });
});

describe("countItemsOutsideDates", () => {
  it("counts the items a shorter reschedule left past the end", () => {
    expect(
      countItemsOutsideDates(
        [
          item("2027-03-06T09:00:00", "2027-03-06T10:00:00"),
          item("2027-03-08T09:00:00", "2027-03-08T10:00:00"),
          item("bad", "bad"),
        ],
        DATES,
      ),
    ).toBe(1);
  });
});

describe("groupScheduleByDay", () => {
  it("groups by the wall-clock day and sorts by start, then end", () => {
    const days = groupScheduleByDay([
      item("2027-03-07T09:00:00", "2027-03-07T12:00:00", "Round 3"),
      item("2027-03-06T14:00:00", "2027-03-06T18:00:00", "Round 2"),
      item("2027-03-06T00:30:00", "2027-03-06T01:00:00", "Opening"),
      item("2027-03-06T14:00:00", "2027-03-06T14:30:00", "Photo"),
    ]);
    expect(days.map((d) => [d.date, d.items.map((i) => i.title)])).toEqual([
      ["2027-03-06", ["Opening", "Photo", "Round 2"]],
      ["2027-03-07", ["Round 3"]],
    ]);
  });
});

describe("formatInstantTime", () => {
  it("formats at the venue's clock", () => {
    expect(formatInstantTime("2027-03-06T01:00:00Z", KL)).toBe("9:00 am");
  });

  it("leaves an unreadable value alone", () => {
    expect(formatInstantTime("soon", KL)).toBe("soon");
  });
});
