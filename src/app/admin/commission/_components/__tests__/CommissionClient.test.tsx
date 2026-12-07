// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import CommissionClient from "../CommissionClient";
import type {
  CommissionChange,
  CommissionSchedule,
} from "@/services/commission/schedule";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const NOW = "2026-12-07T07:00:00Z";

function change(overrides: Partial<CommissionChange>): CommissionChange {
  return {
    id: "seed",
    rate: 8,
    effective_at: "2025-12-07T00:00:00Z",
    created_at: "2025-12-07T00:00:00Z",
    cancelled_at: null,
    scheduled_by: null,
    cancelled_by: null,
    ...overrides,
  };
}

const CURRENT = change({});
const PENDING = change({
  id: "pending",
  rate: 10,
  effective_at: "2027-03-01T00:00:00+08:00",
  created_at: "2026-12-01T00:00:00Z",
  scheduled_by: "Aisyah Rahman",
});
const CANCELLED = change({
  id: "cancelled",
  rate: 9.5,
  effective_at: "2027-01-10T00:00:00+08:00",
  created_at: "2026-11-30T00:00:00Z",
  cancelled_at: "2026-11-30T01:00:00Z",
  scheduled_by: "Aisyah Rahman",
  cancelled_by: "Daniel Lee",
});

function renderClient(schedule: CommissionSchedule | null, loadFailed = false) {
  render(
    <CommissionClient
      schedule={schedule}
      loadFailed={loadFailed}
      now={NOW}
      today="2026-12-07"
      earliestIncrease="2027-01-05"
    />,
  );
}

function answer(status: number, body: unknown) {
  mockFetch.mockResolvedValue({
    ok: status < 400,
    status,
    json: async () => body,
  });
}

const rateInput = () => screen.getByLabelText(/New rate/) as HTMLInputElement;
const dateInput = () =>
  screen.getByLabelText(/Effective date/) as HTMLInputElement;
const submit = () =>
  screen.getByRole("button", { name: "Schedule change" }) as HTMLButtonElement;

describe("CommissionClient", () => {
  it("shows the rate in effect, the pending change and the history", () => {
    renderClient({
      current: CURRENT,
      pending: PENDING,
      history: [PENDING, CANCELLED, CURRENT],
    });
    expect(screen.getAllByText("8%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("10%").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/From 1 Mar 2027 · scheduled by Aisyah Rahman/),
    ).toBeTruthy();
    expect(screen.getByText("Cancelled by Daniel Lee")).toBeTruthy();
    expect(screen.getByText("In effect")).toBeTruthy();
    expect(screen.getByText("Scheduled")).toBeTruthy();
    expect(screen.getByText("9.5%")).toBeTruthy();
  });

  it("disables the form while a change is pending, and says why", () => {
    renderClient({
      current: CURRENT,
      pending: PENDING,
      history: [PENDING, CURRENT],
    });
    expect(
      screen.getByText(/Only one change can be pending at a time/),
    ).toBeTruthy();
    expect(rateInput().disabled).toBe(true);
    expect(submit().disabled).toBe(true);
  });

  it("cancels the pending change", async () => {
    answer(200, { data: { ...PENDING, cancelled_at: NOW } });
    renderClient({
      current: CURRENT,
      pending: PENDING,
      history: [PENDING, CURRENT],
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/admin/commission-changes/pending/cancel",
      {
        method: "POST",
      },
    );
  });

  it("shows the function's error when a cancel is refused", async () => {
    answer(409, {
      error: {
        code: "IN_EFFECT",
        message: "This change has already taken effect.",
      },
    });
    renderClient({
      current: CURRENT,
      pending: PENDING,
      history: [PENDING, CURRENT],
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(
      await screen.findByText("This change has already taken effect."),
    ).toBeTruthy();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("previews a reduction effective today and schedules it", async () => {
    answer(201, { data: change({ id: "new", rate: 7.25 }) });
    renderClient({ current: CURRENT, pending: null, history: [CURRENT] });
    expect(dateInput().value).toBe("2026-12-07");
    fireEvent.change(rateInput(), { target: { value: "7.25" } });
    expect(screen.getByTestId("commission-preview").textContent).toBe(
      "Published tournaments keep their current rate. Tournaments published from 7 Dec 2026 pay 7.25%. All organizers will be emailed.",
    );
    fireEvent.click(submit());
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith("/api/v1/admin/commission-changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rate: "7.25", effective_date: "2026-12-07" }),
    });
  });

  it("holds an increase to 28 days' notice", () => {
    renderClient({ current: CURRENT, pending: null, history: [CURRENT] });
    fireEvent.change(rateInput(), { target: { value: "10" } });
    expect(dateInput().min).toBe("2027-01-05");
    expect(screen.getByText(/no earlier than 5 Jan 2027/)).toBeTruthy();
    expect(submit().disabled).toBe(true);
    fireEvent.change(dateInput(), { target: { value: "2027-01-05" } });
    expect(submit().disabled).toBe(false);
    expect(screen.getByTestId("commission-preview").textContent).toContain(
      "from 5 Jan 2027 pay 10%",
    );
  });

  it("refuses a bad or unchanged rate before sending", () => {
    renderClient({ current: CURRENT, pending: null, history: [CURRENT] });
    fireEvent.change(rateInput(), { target: { value: "7.125" } });
    expect(screen.getByText(/at most 2 decimal places/)).toBeTruthy();
    fireEvent.change(rateInput(), { target: { value: "8.00" } });
    expect(screen.getByText("The commission is already 8%.")).toBeTruthy();
    expect(submit().disabled).toBe(true);
  });

  it("shows the function's error when scheduling is refused", async () => {
    answer(409, {
      error: {
        code: "CHANGE_PENDING",
        message: "A change is already scheduled.",
      },
    });
    renderClient({ current: CURRENT, pending: null, history: [CURRENT] });
    fireEvent.change(rateInput(), { target: { value: "7" } });
    fireEvent.click(submit());
    expect(
      await screen.findByText("A change is already scheduled."),
    ).toBeTruthy();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("says so when the schedule couldn't be loaded", () => {
    renderClient(null, true);
    expect(screen.getByRole("alert").textContent).toMatch(/couldn.t be loaded/);
  });
});
