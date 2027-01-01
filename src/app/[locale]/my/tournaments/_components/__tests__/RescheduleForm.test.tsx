// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { RescheduleForm as Form } from "@/services/reschedules/choices";
import RescheduleForm from "../RescheduleForm";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));
const mockFetch = vi.fn();

const player = (
  id: string,
  name: string | null,
  refundable_cents: number,
  refund: Form["players"][number]["refund"] = "available",
) => ({ registration_id: id, name, refundable_cents, refund });

const FORM: Form = {
  checkout_attempt_id: "att-1",
  tournament_name: "KL Open",
  timezone: "Asia/Kuala_Lumpur",
  old_start_date: "2099-03-06",
  old_end_date: "2099-03-07",
  new_start_date: "2099-04-10",
  new_end_date: "2099-04-11",
  choice_deadline: "2099-01-17T04:00:00Z",
  players: [
    player("r1", "Aina Tan", 5000),
    player("r2", "Ben Tan", 4000),
    player("r3", "Cal Tan", 4000),
    player("r4", "Free Tan", 0, "free"),
    player("r5", "Dee Tan", 4000, "charged_back"),
    player("r6", "Eli Tan", 0, "refunded"),
  ],
};

const pick = (name: string, option: RegExp) =>
  fireEvent.click(
    within(screen.getByRole("group", { name })).getByRole("radio", {
      name: option,
    }),
  );
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  mockRefresh.mockReset();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
  vi.stubGlobal("fetch", mockFetch);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RescheduleForm", () => {
  it("lists every player with nothing selected, and why two have no choice", () => {
    render(<RescheduleForm form={FORM} />);
    expect(
      screen.getByRole("heading", {
        name: /KL Open has new dates: 10 Apr – 11 Apr 2099/,
      }),
    ).toBeDefined();
    expect(
      screen.getByText(/moved from 6 Mar – 7 Mar 2099.*17 Jan 2099/),
    ).toBeDefined();
    expect(screen.getAllByRole("radio")).toHaveLength(6);
    expect(screen.queryAllByRole("radio", { checked: true })).toHaveLength(0);
    expect(screen.getByText("Free Tan")).toBeDefined();
    expect(screen.getByText(/entry was free/)).toBeDefined();
    expect(screen.getByText("Dee Tan")).toBeDefined();
    expect(screen.getByText(/already returned this payment/)).toBeDefined();
  });

  it("needs an answer for every player before it goes on", async () => {
    render(<RescheduleForm form={FORM} />);
    pick("Aina Tan", /Keep/);
    click("Confirm Choices");
    const missing = screen.getAllByText("Choose for this player.");
    expect(missing).toHaveLength(2);
    await waitFor(() => expect(document.activeElement).toBe(missing[0]));
    expect(screen.queryByText("Check your choices")).toBeNull();
  });

  it("asks to confirm who stays, who is refunded and the total, then sends it all at once", async () => {
    render(<RescheduleForm form={FORM} />);
    pick("Aina Tan", /Keep/);
    pick("Ben Tan", /Refund RM 40\.00/);
    pick("Cal Tan", /Refund RM 40\.00/);
    expect(screen.getByText("Refund total: RM 80.00")).toBeDefined();
    click("Confirm Choices");

    expect(screen.getByText("Keeping their place: Aina Tan")).toBeDefined();
    expect(
      screen.getByText(/^Refunded, and withdrawn.*: Ben Tan and Cal Tan$/),
    ).toBeDefined();
    expect(screen.getByText("Refund total: RM 80.00")).toBeDefined();
    expect(screen.getByText("You can't change this later.")).toBeDefined();
    expect(mockFetch).not.toHaveBeenCalled();

    click("Yes, Save Choices");
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("/api/v1/me/checkouts/att-1/reschedule-choices");
    expect(JSON.parse(init.body)).toEqual({
      choices: [
        { registration_id: "r1", choice: "keep" },
        { registration_id: "r2", choice: "refund" },
        { registration_id: "r3", choice: "refund" },
      ],
    });
  });

  it("can go back without losing the choices", () => {
    render(
      <RescheduleForm form={{ ...FORM, players: FORM.players.slice(0, 1) }} />,
    );
    pick("Aina Tan", /Keep/);
    click("Confirm Choices");
    expect(screen.getByText("Nobody is refunded.")).toBeDefined();
    click("Back");
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(1);
  });

  it("shows why the choices weren't saved", async () => {
    render(
      <RescheduleForm form={{ ...FORM, players: FORM.players.slice(0, 1) }} />,
    );
    pick("Aina Tan", /Refund/);
    click("Confirm Choices");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: { message: "The time has passed" } }),
    });
    click("Yes, Save Choices");
    expect(await screen.findByText("The time has passed")).toBeDefined();
    mockFetch.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Yes, Save Choices" }),
    );
    expect(await screen.findByText(/Couldn't save the choices/)).toBeDefined();
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
