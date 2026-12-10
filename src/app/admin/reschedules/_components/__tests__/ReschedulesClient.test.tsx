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
import ReschedulesClient from "../ReschedulesClient";
import type { RescheduleRequest } from "../../page";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
  usePathname: () => "/admin/reschedules",
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function request(
  overrides: Partial<RescheduleRequest> = {},
): RescheduleRequest {
  return {
    id: "req-1",
    reason: "Hall flooded",
    status: "pending",
    rejection_reason: null,
    old_start_date: "2099-03-06",
    old_end_date: "2099-03-07",
    new_start_date: "2099-04-10",
    new_end_date: "2099-04-11",
    choice_deadline: null,
    created_at: "2099-01-05T00:00:00Z",
    tournament: {
      id: "t1",
      name: "KL Open",
      timezone: "Asia/Kuala_Lumpur",
      organization: { id: "o1", name: "KL Chess" },
    },
    requester: { first_name: "Olivia", last_name: "Tan" },
    choices: [],
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status < 300, status, json: async () => body } as Response;
}

beforeEach(() => {
  mockRefresh.mockReset();
  mockFetch.mockReset();
});

afterEach(cleanup);

describe("ReschedulesClient", () => {
  it("lists pending requests with the move and the reason", () => {
    render(
      <ReschedulesClient
        requests={[request(), request({ id: "req-2", status: "rejected" })]}
      />,
    );
    expect(screen.getByText("KL Open")).toBeTruthy();
    expect(screen.getByText("Hall flooded")).toBeTruthy();
    expect(screen.getByText(/Reason from Olivia Tan/)).toBeTruthy();
    expect(screen.getByText(/10 Apr – 11 Apr 2099/)).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Approve New Dates" }),
    ).toHaveLength(1);
  });

  it("approves a request", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { data: {} }));
    render(<ReschedulesClient requests={[request()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve New Dates" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/admin/tournament-reschedules/req-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ action: "approve" }),
      }),
    );
  });

  it("rejects only with a reason", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { data: {} }));
    render(<ReschedulesClient requests={[request()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Rejection" }));
    expect(screen.getByText(/provide a reason/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: " Too far out " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Rejection" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch.mock.calls[0][1].body).toBe(
      JSON.stringify({ action: "reject", rejection_reason: "Too far out" }),
    );
  });

  it("shows the server's refusal", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse(409, {
        error: { message: "The tournament has already started." },
      }),
    );
    render(<ReschedulesClient requests={[request()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve New Dates" }));
    expect(
      await screen.findByText("The tournament has already started."),
    ).toBeTruthy();
  });

  it("summarizes players' answers on an approved request", () => {
    render(
      <ReschedulesClient
        requests={[
          request({
            status: "approved",
            choice_deadline: "2000-01-10T00:00:00Z",
            choices: [
              { choice: "keep" },
              { choice: "refund" },
              { choice: null },
            ],
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Approved/ }));
    expect(
      screen.getByText(/3 paid players: 1 kept, 1 refunded, 1 kept by default/),
    ).toBeTruthy();
  });

  it("shows the rejection reason and an empty state", () => {
    render(
      <ReschedulesClient
        requests={[
          request({ status: "rejected", rejection_reason: "Too far out" }),
        ]}
      />,
    );
    expect(screen.getByText(/No reschedule requests/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    expect(screen.getByText("Too far out")).toBeTruthy();
  });
});
