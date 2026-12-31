// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import RescheduleTournament from "../RescheduleTournament";
import type { ManageReschedule } from "@/services/reschedules/manage";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const TOUR_ID = "22222222-2222-4222-8222-222222222222";

function renderPanel(
  overrides: Partial<React.ComponentProps<typeof RescheduleTournament>> = {},
) {
  return render(
    <RescheduleTournament
      orgId={ORG_ID}
      tournamentId={TOUR_ID}
      status="published"
      startDate="2099-09-01"
      endDate="2099-09-02"
      timeZone="Asia/Kuala_Lumpur"
      hasPaidRegistration
      cancellationPending={false}
      reschedule={{ pending: null, approved: null }}
      {...overrides}
    />,
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status < 300, status, json: async () => body } as Response;
}

const APPROVED: NonNullable<ManageReschedule["approved"]> = {
  old_start_date: "2099-08-01",
  old_end_date: "2099-08-02",
  new_start_date: "2099-09-01",
  new_end_date: "2099-09-02",
  choice_deadline: "2099-07-10T04:00:00Z",
  kept: 3,
  refunded: 1,
  waiting: 2,
};

function fillForm(reason = "Hall flooded", open = true) {
  if (open)
    fireEvent.click(screen.getByRole("button", { name: "Request New Dates" }));
  fireEvent.change(screen.getByLabelText("New start date"), {
    target: { value: "2099-10-01" },
  });
  fireEvent.change(screen.getByLabelText("New end date"), {
    target: { value: "2099-10-02" },
  });
  fireEvent.change(screen.getByLabelText("Reason for the new dates"), {
    target: { value: reason },
  });
}

beforeEach(() => {
  mockRefresh.mockReset();
  mockFetch.mockReset();
});

afterEach(cleanup);

describe("RescheduleTournament", () => {
  it("renders nothing for an unpaid tournament with no history", () => {
    const { container } = renderPanel({ hasPaidRegistration: false });
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing for a draft or a started tournament", () => {
    expect(renderPanel({ status: "draft" }).container.innerHTML).toBe("");
    cleanup();
    expect(
      renderPanel({ startDate: "2020-01-01", endDate: "2020-01-02" }).container
        .innerHTML,
    ).toBe("");
  });

  it("is withheld while a cancellation is under review", () => {
    expect(renderPanel({ cancellationPending: true }).container.innerHTML).toBe(
      "",
    );
  });

  it("submits new dates with a reason", async () => {
    mockFetch.mockResolvedValue(jsonResponse(201, { data: {} }));
    renderPanel();
    fillForm("  Hall flooded  ");
    fireEvent.click(screen.getByRole("button", { name: "Submit Request" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith(
      `/api/v1/organizations/${ORG_ID}/tournaments/${TOUR_ID}/reschedule`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          start_date: "2099-10-01",
          end_date: "2099-10-02",
          reason: "Hall flooded",
        }),
      }),
    );
  });

  it("asks for dates and a reason before sending", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Request New Dates" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit Request" }));
    expect(
      screen.getByText("Please choose the new start and end dates."),
    ).toBeTruthy();
    fillForm("   ", false);
    fireEvent.click(screen.getByRole("button", { name: "Submit Request" }));
    expect(
      screen.getByText("Please give a reason for the new dates."),
    ).toBeTruthy();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("shows the server's refusal", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse(422, {
        error: {
          message: "The new start date must be on or before 1 Mar 2100.",
        },
      }),
    );
    renderPanel();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Submit Request" }));
    expect(await screen.findByText(/must be on or before/)).toBeTruthy();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("can close the form", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Request New Dates" }));
    fireEvent.click(screen.getByRole("button", { name: "Never Mind" }));
    expect(screen.queryByLabelText("New start date")).toBeNull();
  });

  it("shows a pending request instead of the button", () => {
    renderPanel({
      reschedule: {
        pending: { new_start_date: "2099-10-01", new_end_date: "2099-10-02" },
        approved: null,
      },
    });
    expect(screen.getByText(/awaiting platform-admin approval/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Request New Dates" }),
    ).toBeNull();
  });

  it("counts the players' answers while they can still choose", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-07-05T00:00:00Z"));
    renderPanel({ reschedule: { pending: null, approved: APPROVED } });
    expect(
      screen.getByText(/3 players keeping their place, 1 refunded, 2 not answered yet/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Request New Dates" }),
    ).toBeNull();
    vi.useRealTimers();
  });

  it("summarizes the outcome once the window has closed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-07-20T00:00:00Z"));
    renderPanel({
      hasPaidRegistration: false,
      reschedule: { pending: null, approved: { ...APPROVED, refunded: 2 } },
    });
    expect(screen.getByText(/2 players took a refund/)).toBeTruthy();
    vi.useRealTimers();
  });
});
