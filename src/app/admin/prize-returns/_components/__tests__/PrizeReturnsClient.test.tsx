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
import PrizeReturnsClient from "../PrizeReturnsClient";
import type { PrizeReturnRow } from "@/services/prizes/returns";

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

function row(overrides: Partial<PrizeReturnRow> = {}): PrizeReturnRow {
  return {
    return_id: "aaaaaaaa-0000-0000-0000-000000000001",
    tournament_id: "t-1",
    tournament_name: "KL Open",
    funder_name: "Acme Sdn Bhd",
    funder_email: "acme@sponsor.test",
    amount_cents: 12000,
    reason: "tournament_cancelled",
    queued_at: "2026-12-01T02:00:00Z",
    last_fired_at: "2026-12-01T02:05:00Z",
    failed_at: "2026-12-01T02:06:00Z",
    processed_at: null,
    manual_reference: null,
    chip_purchase_id: "purchase-1",
    fire_due: true,
    ...overrides,
  };
}

function answer(status: number, body: unknown) {
  mockFetch.mockResolvedValue({
    ok: status < 400,
    status,
    json: async () => body,
  });
}

describe("PrizeReturnsClient", () => {
  it("says so when nothing is owed", () => {
    render(<PrizeReturnsClient returns={[]} />);
    expect(screen.getByText(/Nothing is owed to a funder/)).toBeTruthy();
  });

  it("totals what is still owed and labels a failed return", () => {
    render(
      <PrizeReturnsClient
        returns={[row(), row({ return_id: "r2", amount_cents: 3000 })]}
      />,
    );
    expect(screen.getByText(/2 returns · RM\s?150\.00 owed/)).toBeTruthy();
    expect(screen.getAllByText("Failed").length).toBe(2);
  });

  it("offers no actions on a return CHIP has only just been sent", () => {
    render(
      <PrizeReturnsClient
        returns={[row({ failed_at: null, fire_due: false })]}
      />,
    );
    expect(screen.getByText("With CHIP")).toBeTruthy();
    expect(screen.queryByText("Retry return")).toBeNull();
  });

  it("retries a return and shows the outcome", async () => {
    answer(200, { data: { outcome: "returned" } });
    render(<PrizeReturnsClient returns={[row()]} />);
    fireEvent.click(screen.getByText("Retry return"));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/Returned/),
    );
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/admin/prize-returns/aaaaaaaa-0000-0000-0000-000000000001/refire",
      { method: "POST" },
    );
    expect(mockRefresh).toHaveBeenCalled();
  });

  it("records a return made another way with its reference", async () => {
    answer(200, { data: { recorded: true } });
    render(<PrizeReturnsClient returns={[row({ chip_purchase_id: null })]} />);
    expect(screen.getByText("No CHIP purchase")).toBeTruthy();
    expect(screen.queryByText("Retry return")).toBeNull();
    fireEvent.click(screen.getByText("Record a return made another way"));
    fireEvent.change(screen.getByLabelText(/Transfer reference/), {
      target: { value: "TRF-9" },
    });
    fireEvent.click(screen.getByText("Record"));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/Recorded/),
    );
    const [, init] = mockFetch.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ reference: "TRF-9" });
  });

  it("shows an error the server gives", async () => {
    answer(409, { error: { message: "This return has already been made." } });
    render(<PrizeReturnsClient returns={[row()]} />);
    fireEvent.click(screen.getByText("Retry return"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /already been made/,
      ),
    );
  });

  it("lists recent returns, with the reference of one recorded by hand", () => {
    render(
      <PrizeReturnsClient
        returns={[
          row({
            processed_at: "2026-12-02T00:00:00Z",
            manual_reference: "TRF-1",
            fire_due: false,
          }),
        ]}
      />,
    );
    expect(screen.getByText("Recorded by hand")).toBeTruthy();
    expect(screen.getByText("TRF-1")).toBeTruthy();
  });
});
