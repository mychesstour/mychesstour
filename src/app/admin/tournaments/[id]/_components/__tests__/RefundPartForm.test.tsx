// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import RefundPartForm from "../RefundPartForm";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));
const mockFetch = vi.fn();

const player = (
  registration_id: string,
  name: string,
  refundable_cents = 8000,
  refund_waiting = false,
) => ({
  registration_id,
  name,
  gross_amount_cents: 8000,
  refundable_cents,
  refund_waiting,
});

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  Element.prototype.scrollIntoView = vi.fn();
  render(
    <RefundPartForm
      tournamentId="t1"
      players={[
        player("r1", "Aina Tan"),
        player("r2", "Ben Tan", 5000),
        player("r3", "Cal Tan", 5000, true),
      ]}
    />,
  );
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const box = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name });
const fill = (amount: string, reason: string) => {
  fireEvent.change(screen.getByLabelText(/Refund for each player/), {
    target: { value: amount },
  });
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: reason },
  });
};
const review = () =>
  fireEvent.click(screen.getByRole("button", { name: "Review refund" }));
const confirm = () =>
  fireEvent.click(screen.getByRole("button", { name: "Refund" }));

it("shows what each player has left, and locks one whose refund is on its way", () => {
  expect(screen.getByText("Paid RM 80.00")).toBeTruthy();
  expect(screen.getByText("RM 50.00 left of RM 80.00")).toBeTruthy();
  expect(box(/Cal Tan.*Refund on its way/).disabled).toBe(true);
});

it("asks to confirm the total, then refunds everyone chosen", async () => {
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ data: { refunds: 2, total_cents: 6000 } }),
  });
  fireEvent.click(box(/Everyone/));
  fill("30", " Fee set too high ");
  review();
  expect(mockFetch).not.toHaveBeenCalled();
  expect(screen.getByText("RM 60.00")).toBeTruthy();

  confirm();
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "Refunding RM 60.00 to 2 players.",
    ),
  );
  expect(mockFetch.mock.calls[0][0]).toBe(
    "/api/v1/admin/tournaments/t1/refunds",
  );
  expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
    registration_ids: ["r1", "r2"],
    amount_cents: 3000,
    note: "Fee set too high",
  });
  expect(mockRefresh).toHaveBeenCalledOnce();
  expect(box(/Aina Tan/).checked).toBe(false);
});

it("says what is missing before asking to confirm", () => {
  review();
  expect(screen.getAllByRole("alert").map((e) => e.textContent)).toEqual([
    "Choose who to refund.",
    "Enter an amount in RM, with at most 2 decimal places.",
    "Give a reason. The players see it.",
  ]);

  fireEvent.click(box(/Everyone/));
  fill("60", "Fee set too high");
  expect(screen.getByRole("alert").textContent).toBe(
    "One of the chosen players only has RM 50.00 left to refund.",
  );
  fireEvent.click(box(/Ben Tan/));
  review();
  expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
});

it("shows why the refund was refused and keeps what was entered", async () => {
  mockFetch.mockResolvedValue({
    ok: false,
    json: async () => ({ error: { message: "A payout is being sent." } }),
  });
  fireEvent.click(box(/Aina Tan/));
  fill("30", "Fee set too high");
  review();
  confirm();
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "A payout is being sent.",
    ),
  );
  expect(box(/Aina Tan/).checked).toBe(true);
  expect(mockRefresh).not.toHaveBeenCalled();
});
