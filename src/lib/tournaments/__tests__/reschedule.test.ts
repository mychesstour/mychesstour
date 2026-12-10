import { describe, expect, it } from "vitest";
import {
  addCalendarMonths,
  isRescheduleChoice,
  latestRescheduleStart,
  rescheduleDateProblem,
} from "../reschedule";

const base = {
  oldStart: "2027-03-06",
  oldEnd: "2027-03-07",
  today: "2027-01-10",
};

describe("addCalendarMonths", () => {
  it("adds whole months", () => {
    expect(addCalendarMonths("2027-03-06", 6)).toBe("2027-09-06");
  });

  it("clamps to the last day of a shorter month, as Postgres does", () => {
    expect(addCalendarMonths("2026-08-31", 6)).toBe("2027-02-28");
    expect(addCalendarMonths("2027-08-31", 6)).toBe("2028-02-29");
  });

  it("leaves a malformed date alone", () => {
    expect(addCalendarMonths("soon", 6)).toBe("soon");
  });
});

describe("latestRescheduleStart", () => {
  it("is six months after the original start", () => {
    expect(latestRescheduleStart("2027-03-06")).toBe("2027-09-06");
  });
});

describe("rescheduleDateProblem", () => {
  it("accepts new dates within the window", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-04-10",
        newEnd: "2027-04-11",
      }),
    ).toBeNull();
  });

  it("accepts an earlier date that is still in the future", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-01-11",
        newEnd: "2027-01-11",
      }),
    ).toBeNull();
  });

  it("refuses a value that isn't a real calendar date", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-02-30",
        newEnd: "2027-03-01",
      }),
    ).toBe("invalid");
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: 20270410,
        newEnd: "2027-04-11",
      }),
    ).toBe("invalid");
  });

  it("refuses an end before the start", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-04-10",
        newEnd: "2027-04-09",
      }),
    ).toBe("end_before_start");
  });

  it("refuses the current dates", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-03-06",
        newEnd: "2027-03-07",
      }),
    ).toBe("unchanged");
  });

  it("accepts a change to the end date alone", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-03-06",
        newEnd: "2027-03-08",
      }),
    ).toBeNull();
  });

  it("refuses a start today or earlier at the venue", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-01-10",
        newEnd: "2027-01-11",
      }),
    ).toBe("not_future");
  });

  it("refuses a start more than six months after the original", () => {
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-09-06",
        newEnd: "2027-09-07",
      }),
    ).toBeNull();
    expect(
      rescheduleDateProblem({
        ...base,
        newStart: "2027-09-07",
        newEnd: "2027-09-08",
      }),
    ).toBe("too_late");
  });
});

describe("isRescheduleChoice", () => {
  it("accepts keep and refund only", () => {
    expect(isRescheduleChoice("keep")).toBe(true);
    expect(isRescheduleChoice("refund")).toBe(true);
    expect(isRescheduleChoice("withdraw")).toBe(false);
    expect(isRescheduleChoice(undefined)).toBe(false);
  });
});
