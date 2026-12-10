import { describe, expect, it } from "vitest";
import {
  scheduleRowErrors,
  toScheduleItems,
  toScheduleRows,
  tournamentDays,
} from "../schedule";

const KL = "Asia/Kuala_Lumpur";
const row = (overrides = {}) => ({
  id: "r1",
  title: "Round 1",
  date: "2027-03-06",
  startTime: "09:00",
  endTime: "13:00",
  ...overrides,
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
  it("turns venue wall-clock times into instants and back", () => {
    const items = toScheduleItems([row({ title: " Round 1 " })], KL);
    expect(items).toEqual([
      {
        title: "Round 1",
        starts_at: "2027-03-06T09:00:00+08:00",
        ends_at: "2027-03-06T13:00:00+08:00",
      },
    ]);
    expect(toScheduleRows(items, KL)).toEqual([{ ...row(), id: "schedule-0" }]);
  });

  it("shows an item ending at midnight as ending at 23:59", () => {
    expect(
      toScheduleRows(
        [
          {
            title: "Blitz night",
            starts_at: "2027-03-06T20:00:00+08:00",
            ends_at: "2027-03-07T00:00:00+08:00",
          },
        ],
        KL,
      )[0],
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
});
