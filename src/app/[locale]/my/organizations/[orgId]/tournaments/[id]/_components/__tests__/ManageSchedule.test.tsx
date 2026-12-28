// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ManageSchedule from "../ManageSchedule";

afterEach(cleanup);

const props = {
  startDate: "2099-03-06",
  endDate: "2099-03-07",
  timeZone: "Asia/Kuala_Lumpur",
};

describe("ManageSchedule", () => {
  it("invites the organizer to add a schedule", () => {
    render(<ManageSchedule items={[]} {...props} />);
    expect(screen.getByText(/No schedule yet/)).toBeTruthy();
  });

  it("lists the schedule by day, each title before its time at the venue", () => {
    render(
      <ManageSchedule
        items={[
          {
            title: "Round 2",
            starts_at: "2099-03-06T14:00:00",
            ends_at: "2099-03-06T18:00:00",
          },
          {
            title: "Round 1",
            starts_at: "2099-03-06T09:00:00",
            ends_at: "2099-03-06T13:00:00",
          },
          {
            title: "Prize giving",
            starts_at: "2099-03-07T18:00:00",
            ends_at: "2099-03-07T18:00:00",
          },
        ]}
        {...props}
      />,
    );
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([
      "Round 1" + "9:00 am – 1:00 pm",
      "Round 2" + "2:00 pm – 6:00 pm",
      "Prize giving" + "6:00 pm",
    ]);
    expect(screen.getByText(/Friday, 6 Mar 2099/)).toBeTruthy();
    expect(screen.getByText("Times are at the venue (MYT).")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("warns about items a reschedule left outside the dates", () => {
    render(
      <ManageSchedule
        items={[
          {
            title: "Round 5",
            starts_at: "2099-03-08T09:00:00",
            ends_at: "2099-03-08T13:00:00",
          },
        ]}
        {...props}
      />,
    );
    expect(screen.getByRole("alert").textContent).toMatch(
      /1 item falls outside/,
    );
  });
});
