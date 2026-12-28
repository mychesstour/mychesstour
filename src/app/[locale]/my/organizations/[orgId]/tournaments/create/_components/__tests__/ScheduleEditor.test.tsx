// @vitest-environment jsdom
import React, { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ScheduleEditor from "../ScheduleEditor";
import type { ScheduleRow } from "../../types";

afterEach(cleanup);

let latest: ScheduleRow[] = [];

function record(rows: ScheduleRow[]) {
  latest = rows;
}

function Harness({
  initial = [],
  startDate = "2099-03-06",
  endDate = "2099-03-07",
  locked = false,
  showErrors = false,
}: {
  initial?: ScheduleRow[];
  startDate?: string;
  endDate?: string;
  locked?: boolean;
  showErrors?: boolean;
}) {
  const [rows, setRows] = useState(initial);
  return (
    <ScheduleEditor
      rows={rows}
      onChange={(next) => {
        record(next);
        setRows(next);
      }}
      startDate={startDate}
      endDate={endDate}
      timeZone="Asia/Kuala_Lumpur"
      locked={locked}
      showErrors={showErrors}
    />
  );
}

const ROW: ScheduleRow = {
  id: "r1",
  title: "Round 1",
  date: "2099-03-06",
  startTime: "09:00",
  endTime: "13:00",
};

describe("ScheduleEditor", () => {
  it("asks for an item once the step is submitted with none", () => {
    render(<Harness showErrors />);
    expect(
      screen.getByText("Add at least one item to the schedule."),
    ).toBeTruthy();
    cleanup();
    render(<Harness showErrors locked />);
    expect(
      screen.queryByText("Add at least one item to the schedule."),
    ).toBeNull();
  });

  it("asks for the dates before offering a schedule", () => {
    render(<Harness startDate="" />);
    expect(screen.getByText("Set the start and end dates first.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add Schedule Item" }),
    ).toBeNull();
  });

  it("adds, fills in and removes items", () => {
    render(<Harness />);
    expect(screen.getByText(/Times are at the venue \(MYT\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Schedule Item" }));
    fireEvent.change(screen.getByLabelText("Item"), {
      target: { value: "Round 1" },
    });
    fireEvent.change(screen.getByLabelText("Day"), {
      target: { value: "2099-03-07" },
    });
    fireEvent.change(screen.getByLabelText("Starts"), {
      target: { value: "09:00" },
    });
    fireEvent.change(screen.getByLabelText("Ends"), {
      target: { value: "13:00" },
    });
    expect(latest).toEqual([
      expect.objectContaining({
        title: "Round 1",
        date: "2099-03-07",
        startTime: "09:00",
        endTime: "13:00",
      }),
    ]);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "—",
      "Fri, 6 Mar",
      "Sat, 7 Mar",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Add Schedule Item" }));
    expect(latest[1].date).toBe("2099-03-07");

    fireEvent.click(screen.getAllByRole("button", { name: "Remove item" })[0]);
    expect(latest).toHaveLength(1);
    expect(latest[0].title).toBe("");
  });

  it("shows each row's problem once errors are on", () => {
    render(<Harness initial={[{ ...ROW, endTime: "08:00" }]} showErrors />);
    expect(screen.getByText("The item ends before it starts.")).toBeTruthy();
  });

  it("marks an overlapping item until its times are fixed", () => {
    render(
      <Harness
        initial={[
          { ...ROW, startTime: "10:00", endTime: "12:00" },
          { ...ROW, id: "r2", startTime: "11:00", endTime: "13:00" },
        ]}
        showErrors
      />,
    );
    const message = "The item starts before an earlier one ends.";
    expect(screen.getAllByText(message)).toHaveLength(1);
    const [first, second] = screen.getAllByLabelText("Starts");
    expect(first.getAttribute("aria-invalid")).toBe("false");
    expect(second.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(second, { target: { value: "12:00" } });
    expect(screen.queryByText(message)).toBeNull();
  });

  it("blanks a day that is no longer within the dates", () => {
    render(<Harness initial={[{ ...ROW, date: "2099-03-09" }]} showErrors />);
    expect((screen.getByLabelText("Day") as HTMLSelectElement).value).toBe("");
    expect(
      screen.getByText("Pick a day within the tournament's dates."),
    ).toBeTruthy();
  });

  it("stops offering more items at the limit", () => {
    render(
      <Harness
        initial={Array.from({ length: 50 }, (_, i) => ({
          ...ROW,
          id: `r${i}`,
        }))}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Add Schedule Item" }),
    ).toBeNull();
    expect(
      screen.getByText("A schedule can have at most 50 items."),
    ).toBeTruthy();
  });

  it("can't be changed once locked", () => {
    render(<Harness initial={[ROW]} locked />);
    expect(
      (screen.getByLabelText("Item") as HTMLInputElement).closest("fieldset")
        ?.disabled,
    ).toBe(true);
  });
});
