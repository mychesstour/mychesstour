import { describe, expect, it } from "vitest";
import {
  latestDeadline,
  scheduleRowErrors,
  toScheduleItems,
  toScheduleRows,
  tournamentDays,
} from "../schedule";

const row = (overrides = {}) => ({
  id: "r1",
  title: "Round 1",
  date: "2027-03-06",
  startTime: "09:00",
  endTime: "13:00",
  ...overrides,
});

describe("latestDeadline", () => {
  it("is an hour before the first item, whatever order they are in", () => {
    expect(latestDeadline([row(), row({ id: "r0", startTime: "08:00" })])).toBe(
      "2027-03-06T07:00",
    );
    expect(latestDeadline([row({ startTime: "00:30" })])).toBe(
      "2027-03-05T23:30",
    );
    expect(latestDeadline([row({ startTime: "" })])).toBeNull();
    expect(latestDeadline([])).toBeNull();
  });
});

describe("tournamentDays", () => {
  it("lists every day from start to end", () => {
    expect(tournamentDays("2027-02-27", "2027-03-02")).toEqual([
      "2027-02-27",
      "2027-02-28",
      "2027-03-01",
      "2027-03-02",
    ]);
  });

  it("is empty until both dates are set in order, and capped at a month", () => {
    expect(tournamentDays("", "2027-03-02")).toEqual([]);
    expect(tournamentDays("2027-03-02", "2027-03-01")).toEqual([]);
    expect(tournamentDays("2027-01-01", "2027-12-31")).toHaveLength(31);
  });
});

describe("toScheduleItems / toScheduleRows", () => {
  it("sends venue wall-clock times as they are and reads them back", () => {
    const items = toScheduleItems([row({ title: " Round 1 " })]);
    expect(items).toEqual([
      {
        title: "Round 1",
        starts_at: "2027-03-06T09:00:00",
        ends_at: "2027-03-06T13:00:00",
      },
    ]);
    expect(toScheduleRows(items)).toEqual([{ ...row(), id: "schedule-0" }]);
  });

  it("shows an item ending at midnight as ending at 23:59", () => {
    expect(
      toScheduleRows([
        {
          title: "Blitz night",
          starts_at: "2027-03-06T20:00:00",
          ends_at: "2027-03-07T00:00:00",
        },
      ])[0],
    ).toMatchObject({
      date: "2027-03-06",
      startTime: "20:00",
      endTime: "23:59",
    });
  });
});

describe("scheduleRowErrors", () => {
  it("passes a complete row inside the dates", () => {
    expect(scheduleRowErrors([row()], "2027-03-06", "2027-03-07")).toEqual({});
  });

  it("names the first problem of each row", () => {
    expect(
      scheduleRowErrors(
        [
          row({ id: "a", title: " " }),
          row({ id: "b", date: "2027-03-09" }),
          row({ id: "c", date: "" }),
          row({ id: "d", endTime: "" }),
          row({ id: "e", startTime: "14:00", endTime: "13:00" }),
        ],
        "2027-03-06",
        "2027-03-07",
      ),
    ).toEqual({
      a: "scheduleTitleRequired",
      b: "scheduleDayRequired",
      c: "scheduleDayRequired",
      d: "scheduleTimeRequired",
      e: "scheduleEndBeforeStart",
    });
  });

  it("marks the item that starts before an earlier one ends, in any order", () => {
    const first = row({ id: "a", startTime: "10:00", endTime: "12:00" });
    const second = row({ id: "b", startTime: "11:00", endTime: "13:00" });
    for (const rows of [
      [first, second],
      [second, first],
    ]) {
      expect(scheduleRowErrors(rows, "2027-03-06", "2027-03-07")).toEqual({
        b: "scheduleOverlap",
      });
    }
  });

  it("allows back-to-back items and the same times on another day", () => {
    expect(
      scheduleRowErrors(
        [
          row({ id: "a", startTime: "10:00", endTime: "12:00" }),
          row({ id: "b", startTime: "12:00", endTime: "14:00" }),
          row({
            id: "c",
            date: "2027-03-07",
            startTime: "10:00",
            endTime: "12:00",
          }),
        ],
        "2027-03-06",
        "2027-03-07",
      ),
    ).toEqual({});
  });

  it("keeps a row's own problem over an overlap", () => {
    expect(
      scheduleRowErrors(
        [row({ id: "a" }), row({ id: "b", title: "" })],
        "2027-03-06",
        "2027-03-07",
      ),
    ).toEqual({ b: "scheduleTitleRequired" });
  });
});
