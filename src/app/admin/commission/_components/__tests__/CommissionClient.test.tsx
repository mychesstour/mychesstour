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
    id: 1,
    plan: "standard",
    rate: 8,
    min_cents: 200,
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
  id: 2,
  rate: 10,
  effective_at: "2027-03-01T00:00:00+08:00",
  created_at: "2026-12-01T00:00:00Z",
  scheduled_by: "Aisyah Rahman",
});
const CANCELLED = change({
  id: 3,
  rate: 9.5,
  effective_at: "2027-01-10T00:00:00+08:00",
  created_at: "2026-11-30T00:00:00Z",
  cancelled_at: "2026-11-30T01:00:00Z",
  scheduled_by: "Aisyah Rahman",
  cancelled_by: "Daniel Lee",
});

function standardOnly(
  current: CommissionChange | null,
  pending: CommissionChange | null,
  history: CommissionChange[],
): CommissionSchedule {
  return {
    plans: [
      { plan: "standard", current, pending },
      { plan: "sports_body", current: null, pending: null },
    ],
    history,
  };
}

function renderClient(schedule: CommissionSchedule | null, loadFailed = false) {
  render(
    <CommissionClient
      schedule={schedule}
      loadFailed={loadFailed}
      now={NOW}
      today="2026-12-07"
      earliestIncrease="2027-01-07"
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
const minInput = () =>
  screen.getByLabelText(/Minimum \(RM\)/) as HTMLInputElement;
const planSelect = () => screen.getByLabelText("Plan") as HTMLSelectElement;
const dateInput = () =>
  screen.getByLabelText(/Effective date/) as HTMLInputElement;
const submit = () =>
  screen.getByRole("button", { name: "Schedule change" }) as HTMLButtonElement;

describe("CommissionClient", () => {
  it("shows the rate in effect, the pending change and the history", () => {
    renderClient(standardOnly(CURRENT, PENDING, [PENDING, CANCELLED, CURRENT]));
    expect(screen.getAllByText("8%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("10%").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/from 1 Mar 2027 · scheduled by Aisyah Rahman/),
    ).toBeTruthy();
    expect(screen.getByText("Cancelled by Daniel Lee")).toBeTruthy();
    expect(screen.getByText("In effect")).toBeTruthy();
    expect(screen.getByText("Scheduled")).toBeTruthy();
    expect(screen.getByText("9.5%")).toBeTruthy();
  });

  it("disables the form while a change is pending, and says why", () => {
    renderClient(standardOnly(CURRENT, PENDING, [PENDING, CURRENT]));
    expect(
      screen.getByText(/Only one change per plan can be pending at a time/),
    ).toBeTruthy();
    expect(rateInput().disabled).toBe(true);
    expect(submit().disabled).toBe(true);
  });

  it("cancels the pending change", async () => {
    answer(200, { data: { ...PENDING, cancelled_at: NOW } });
    renderClient(standardOnly(CURRENT, PENDING, [PENDING, CURRENT]));
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/admin/commission-changes/2/cancel",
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
    renderClient(standardOnly(CURRENT, PENDING, [PENDING, CURRENT]));
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(
      await screen.findByText("This change has already taken effect."),
    ).toBeTruthy();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("previews a reduction effective today and schedules it", async () => {
    answer(201, { data: change({ id: 9, rate: 7.25 }) });
    renderClient(standardOnly(CURRENT, null, [CURRENT]));
    expect(dateInput().value).toBe("2026-12-07");
    expect(minInput().value).toBe("2.00");
    fireEvent.change(rateInput(), { target: { value: "7.25" } });
    expect(screen.getByTestId("commission-preview").textContent).toBe(
      "Published tournaments keep their current rate. Tournaments published from 7 Dec 2026 on the Standard plan pay 7.25% · min RM 2.00. Organizers on that plan will be emailed.",
    );
    fireEvent.click(submit());
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith("/api/v1/admin/commission-changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan: "standard",
        rate: "7.25",
        minimum: "2.00",
        effective_date: "2026-12-07",
      }),
    });
  });

  it("holds a higher minimum to 30 days' notice", () => {
    renderClient(standardOnly(CURRENT, null, [CURRENT]));
    fireEvent.change(rateInput(), { target: { value: "8" } });
    fireEvent.change(minInput(), { target: { value: "3" } });
    expect(dateInput().min).toBe("2027-01-07");
    expect(submit().disabled).toBe(true);
  });

  it("schedules for another plan, starting from that plan's minimum", () => {
    const sportsBody = change({ id: 5, plan: "sports_body", rate: 5 });
    renderClient({
      plans: [
        { plan: "standard", current: CURRENT, pending: PENDING },
        { plan: "sports_body", current: sportsBody, pending: null },
      ],
      history: [PENDING, sportsBody, CURRENT],
    });
    expect(rateInput().disabled).toBe(true);
    fireEvent.change(planSelect(), { target: { value: "sports_body" } });
    expect(rateInput().disabled).toBe(false);
    expect(minInput().value).toBe("2.00");
    fireEvent.change(rateInput(), { target: { value: "5" } });
    expect(
      screen.getByText("The Sports body plan is already 5% · min RM 2.00."),
    ).toBeTruthy();
  });

  it("holds an increase to 30 days' notice", () => {
    renderClient(standardOnly(CURRENT, null, [CURRENT]));
    fireEvent.change(rateInput(), { target: { value: "10" } });
    expect(dateInput().min).toBe("2027-01-07");
    expect(screen.getByText(/no earlier than 7 Jan 2027/)).toBeTruthy();
    expect(submit().disabled).toBe(true);
    fireEvent.change(dateInput(), { target: { value: "2027-01-07" } });
    expect(submit().disabled).toBe(false);
    expect(screen.getByTestId("commission-preview").textContent).toContain(
      "from 7 Jan 2027 on the Standard plan pay 10% · min RM 2.00",
    );
  });

  it("refuses a bad or unchanged rate before sending", () => {
    renderClient(standardOnly(CURRENT, null, [CURRENT]));
    fireEvent.change(rateInput(), { target: { value: "7.125" } });
    expect(screen.getByText(/at most 2 decimal places/)).toBeTruthy();
    fireEvent.change(rateInput(), { target: { value: "8.00" } });
    expect(
      screen.getByText("The Standard plan is already 8% · min RM 2.00."),
    ).toBeTruthy();
    expect(submit().disabled).toBe(true);
  });

  it("refuses a minimum above the lowest paid entry before sending", () => {
    renderClient(standardOnly(CURRENT, null, [CURRENT]));
    fireEvent.change(rateInput(), { target: { value: "5" } });
    fireEvent.change(minInput(), { target: { value: "5.01" } });
    fireEvent.change(dateInput(), { target: { value: "2027-01-07" } });
    expect(
      screen.getByText(
        "The minimum can't be more than RM 5.00, the lowest a paid entry can cost.",
      ),
    ).toBeTruthy();
    expect(submit().disabled).toBe(true);
    fireEvent.change(minInput(), { target: { value: "5.00" } });
    expect(submit().disabled).toBe(false);
  });

  it("shows the function's error when scheduling is refused", async () => {
    answer(409, {
      error: {
        code: "CHANGE_PENDING",
        message: "A change is already scheduled.",
      },
    });
    renderClient(standardOnly(CURRENT, null, [CURRENT]));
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
