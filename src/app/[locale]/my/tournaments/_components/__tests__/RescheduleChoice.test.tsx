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
import RescheduleChoice, { RescheduleMovedLine } from "../RescheduleChoice";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const RESCHEDULE = {
  old_start_date: "2099-03-06",
  old_end_date: "2099-03-07",
  new_start_date: "2099-04-10",
  new_end_date: "2099-04-11",
  choice_deadline: "2099-01-17T04:00:00Z",
  choice: null,
  open: true,
  refundable: true,
} as const;

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status < 300, status, json: async () => body } as Response;
}

function renderChoice(choice: "keep" | "refund" | null = null) {
  return render(
    <RescheduleChoice
      registrationId="reg-1"
      reschedule={{ ...RESCHEDULE, choice }}
      timeZone="Asia/Kuala_Lumpur"
    />,
  );
}

beforeEach(() => {
  mockRefresh.mockReset();
  mockFetch.mockReset();
});

afterEach(cleanup);

describe("RescheduleChoice", () => {
  it("shows both date ranges and the deadline", () => {
    renderChoice();
    expect(screen.getByText(/New dates: 10 Apr – 11 Apr 2099/)).toBeTruthy();
    expect(screen.getByText(/moved from 6 Mar – 7 Mar 2099/)).toBeTruthy();
    expect(screen.getByText(/17 Jan 2099/)).toBeTruthy();
  });

  it("keeps the place", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { data: {} }));
    renderChoice();
    fireEvent.click(screen.getByRole("button", { name: "Keep My Place" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/me/registrations/reg-1/reschedule-choice",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ choice: "keep" }),
      }),
    );
  });

  it("asks before refunding, and can go back", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { data: {} }));
    renderChoice();
    fireEvent.click(screen.getByRole("button", { name: "Take a Refund" }));
    expect(mockFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Take a Refund" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, Refund" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch.mock.calls[0][1].body).toBe(
      JSON.stringify({ choice: "refund" }),
    );
  });

  it("offers only the refund once the place is kept", () => {
    renderChoice("keep");
    expect(screen.queryByRole("button", { name: "Keep My Place" })).toBeNull();
    expect(screen.getByText(/The place is kept/)).toBeTruthy();
  });

  it("shows the server's message when the choice is refused", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse(409, {
        error: { message: "The time to choose has passed." },
      }),
    );
    renderChoice();
    fireEvent.click(screen.getByRole("button", { name: "Keep My Place" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The time to choose has passed.",
    );
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("falls back to a generic message", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => Promise.reject(new Error("x")),
    });
    renderChoice();
    fireEvent.click(screen.getByRole("button", { name: "Keep My Place" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Couldn't save/,
    );
  });
});

describe("RescheduleMovedLine", () => {
  it("names the original dates", () => {
    render(
      <RescheduleMovedLine
        reschedule={RESCHEDULE}
        timeZone="Asia/Kuala_Lumpur"
      />,
    );
    expect(screen.getByText(/^Moved from 6 Mar – 7 Mar 2099/)).toBeTruthy();
  });
});
