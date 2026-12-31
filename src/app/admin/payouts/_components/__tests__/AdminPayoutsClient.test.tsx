// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AdminPayoutsClient from "../AdminPayoutsClient";
import type { AdminPayout, AdminPayoutCandidate } from "@/services/payouts/admin-queue";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const CANDIDATE: AdminPayoutCandidate = {
  tournament_id: "aaaaaaaa-0000-0000-0000-000000000001",
  tournament_name: "Selangor Open",
  end_date: "2026-11-01",
  organizer: "Org",
  recipient: "Org",
  is_beneficiary: false,
  available_cents: 6400,
  blocked: null,
};

function renderClient() {
  render(
    <AdminPayoutsClient data={{ candidates: [CANDIDATE], payouts: [] }} />,
  );
  return {
    input: screen.getByLabelText("Amount (RM)"),
    payOut: screen.getByRole("button", { name: "Pay Out" }),
  };
}

describe("AdminPayoutsClient amount", () => {
  it.each([
    ["100", /more than the RM 64\.00 available/],
    ["9.99", /minimum payout is RM 10\.00/],
    ["0", /Enter an amount/],
    ["-5", /Enter an amount/],
  ])(
    "refuses %s on the spot, without calling the server",
    (value, expected) => {
      const { input, payOut } = renderClient();
      fireEvent.change(input, { target: { value } });

      expect(screen.getByRole("alert").textContent).toMatch(expected);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect((payOut as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(payOut);
      expect(screen.queryByText("Confirm Payout")).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
    },
  );

  it.each(["64", "10", "32.50"])(
    "lets %s through to the confirmation",
    (value) => {
      const { input, payOut } = renderClient();
      fireEvent.change(input, { target: { value } });

      expect(screen.queryByRole("alert")).toBeNull();
      expect((payOut as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(payOut);
      expect(screen.queryByText("Confirm Payout")).not.toBeNull();
    },
  );

  it("says the rest of a partial payout is paid later", () => {
    const { input } = renderClient();
    fireEvent.change(input, { target: { value: "32.50" } });
    expect(screen.getByText(/The rest is paid by the next daily run/)).toBeTruthy();
  });

  it("pays the full amount when left blank", () => {
    const { payOut } = renderClient();

    expect((payOut as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(payOut);
    expect(screen.getByText(/moves real money/).textContent).toMatch(
      /^Send RM 64\.00 to Org\?/,
    );
  });
});

describe("AdminPayoutsClient early payouts", () => {
  const EARLY: AdminPayout = {
    id: "request-4",
    payout_id: null,
    request_id: 4,
    kind: "early",
    status: "pending",
    request_status: "pending",
    amount_cents: 250000,
    failure_reason: null,
    failure_detail: null,
    gateway_receipt_url: null,
    awaiting_budget: false,
    can_resend: false,
    can_retry: false,
    created_at: "2026-11-01T00:00:00Z",
    processed_at: null,
    tournament: { id: "t1", name: "Selangor Open" },
    organizer: { id: "o1", name: "Org" },
    recipient: { id: "o1", name: "Org" },
    is_beneficiary: false,
    bank: null,
  };

  it("labels a request waiting for review and links to it", () => {
    render(<AdminPayoutsClient data={{ candidates: [], payouts: [EARLY] }} />);
    expect(screen.getByText("Awaiting review")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Review request →" }).getAttribute("href"),
    ).toBe("/admin/payouts/4");
  });

  it("labels a rejected request as rejected, not pending", () => {
    render(
      <AdminPayoutsClient
        data={{ candidates: [], payouts: [{ ...EARLY, request_status: "rejected" }] }}
      />,
    );
    expect(screen.getByText("Rejected")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View request" })).toBeTruthy();
  });

  it("offers a retry on a payout that can be re-sent, and says what happened", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { outcome: "awaiting_budget" } }),
    });
    render(
      <AdminPayoutsClient
        data={{
          candidates: [],
          payouts: [
            {
              ...EARLY,
              id: "p-1",
              payout_id: "p-1",
              request_id: null,
              kind: "automatic",
              request_status: "approved",
              can_resend: true,
            },
            { ...EARLY, id: "other", request_status: "approved" },
          ],
        }}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "Retry send" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(mockFetch).toHaveBeenCalledWith("/api/v1/admin/payouts/p-1/send", {
      method: "POST",
    });
    expect(screen.getByRole("status").textContent).toMatch(/Still waiting on CHIP Send budget/);
  });

  it("retries a failed early transfer by queueing its request again", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { outcome: "sent" } }),
    });
    render(
      <AdminPayoutsClient
        data={{
          candidates: [],
          payouts: [
            {
              ...EARLY,
              id: "p-2",
              payout_id: "p-2",
              status: "failed",
              request_status: "approved",
              can_retry: true,
            },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry send" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(mockFetch).toHaveBeenCalledWith("/api/v1/admin/payouts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tournament_id: "t1", early_payout_request_id: 4 }),
    });
  });

  it("gives automatic payouts no review link", () => {
    render(
      <AdminPayoutsClient
        data={{
          candidates: [],
          payouts: [
            { ...EARLY, request_id: null, kind: "automatic", request_status: "approved" },
          ],
        }}
      />,
    );
    expect(screen.queryByRole("link", { name: /request/ })).toBeNull();
  });

  it("shows a failure in words and the recorded reason behind it", () => {
    render(
      <AdminPayoutsClient
        data={{
          candidates: [],
          payouts: [
            {
              ...EARLY,
              kind: "automatic",
              request_status: "approved",
              status: "failed",
              failure_reason: "The transfer could not be completed.",
              failure_detail: 'chip_send_400: {"message":"invalid bank account"}',
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("The transfer could not be completed.")).toBeTruthy();
    expect(
      screen.getByText('chip_send_400: {"message":"invalid bank account"}'),
    ).toBeTruthy();
  });
});
