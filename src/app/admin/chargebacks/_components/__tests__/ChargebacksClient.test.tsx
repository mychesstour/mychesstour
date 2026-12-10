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
import ChargebacksClient from "../ChargebacksClient";
import type { ChargebackRow } from "@/services/chargebacks/chargebacks";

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

function row(overrides: Partial<ChargebackRow> = {}): ChargebackRow {
  return {
    id: "cccccccc-0000-0000-0000-000000000001",
    status: "open",
    kind: "registration",
    tournament_id: "t-1",
    tournament_name: "KL Open",
    organization_name: "KL Club",
    payer_name: "Aminah Yusof",
    player_names: ["Aminah Yusof", "Hakim Yusof"],
    amount_cents: 20000,
    booked_cents: 20000,
    organizer_loss_cents: 18400,
    payment_method: "visa",
    opened_at: "2026-12-01T02:00:00Z",
    resolved_at: "",
    shortfall_cents: 0,
    ...overrides,
  };
}

describe("ChargebacksClient", () => {
  it("lists open chargebacks with what was booked, and resolved ones apart", () => {
    render(
      <ChargebacksClient
        chargebacks={[
          row(),
          row({
            id: "cccccccc-0000-0000-0000-000000000002",
            status: "reversed",
            payer_name: "Siti Rahman",
            player_names: ["Siti Rahman"],
            organizer_loss_cents: 9200,
            resolved_at: "2026-12-05T02:00:00Z",
          }),
        ]}
      />,
    );

    expect(screen.getByText("Aminah Yusof")).toBeTruthy();
    expect(screen.getByText("Aminah Yusof, Hakim Yusof")).toBeTruthy();
    expect(
      screen.getByText(/RM 184\.00 came off the organizer's revenue/),
    ).toBeTruthy();
    expect(screen.getByText("Reversed")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Close as lost" }),
    ).toHaveLength(1);
  });

  it("says when nothing was booked, and what is owed back", () => {
    render(
      <ChargebacksClient
        chargebacks={[
          row({ booked_cents: 0, organizer_loss_cents: 0, player_names: [] }),
          row({
            id: "cccccccc-0000-0000-0000-000000000003",
            shortfall_cents: 9200,
          }),
          row({
            id: "cccccccc-0000-0000-0000-000000000004",
            kind: "prize_funding",
            payer_name: "Acme Sdn Bhd",
            organizer_loss_cents: 0,
            player_names: [],
          }),
        ]}
      />,
    );

    expect(screen.getByText(/nothing was booked/)).toBeTruthy();
    expect(screen.getByText(/owes it back/).textContent).toMatch(/RM 92\.00/);
    expect(screen.getByText("RM 200.00 came off the prize pool.")).toBeTruthy();
  });

  it("closes a chargeback as lost and refreshes", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ data: { status: "lost" } }),
    });
    render(<ChargebacksClient chargebacks={[row()]} />);

    fireEvent.click(screen.getByRole("button", { name: "Close as lost" }));

    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/admin/chargebacks/cccccccc-0000-0000-0000-000000000001/close",
      { method: "POST" },
    );
  });

  it("shows the server's refusal", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 409,
      json: () =>
        Promise.resolve({
          error: { message: "This chargeback has already been resolved." },
        }),
    });
    render(<ChargebacksClient chargebacks={[row()]} />);

    fireEvent.click(screen.getByRole("button", { name: "Close as lost" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "This chargeback has already been resolved.",
    );
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
