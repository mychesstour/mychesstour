// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PrizePoolPanel from "../PrizePoolPanel";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const pool = (funded: number) => ({
  distribution: "platform",
  declared_cents: 50000,
  funded_cents: funded,
  paid_out_cents: 0,
  balance_cents: funded,
  reserved_cents: 0,
  pending_review_cents: 0,
  available_cents: funded,
  fully_funded: funded >= 50000,
});

function respond(
  funded: number,
  {
    status = funded >= 50000 ? "published" : "pending_funding",
    fundings = [] as unknown[],
    missing = [] as string[],
  } = {},
) {
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.endsWith("/prize-funding")) {
      return { ok: true, json: async () => ({ data: { linked: 1, missing_contacts: [], released: false } }) };
    }
    return {
      ok: true,
      json: async () => ({
        data: { pool: pool(funded), status, fundings, missing_contacts: missing },
      }),
    };
  });
}

const funding = (over: Record<string, unknown>) => ({
  id: "f-1",
  funder_name: "Acme",
  funder_email: "pay@acme.test",
  amount_cents: 45000,
  status: "pending",
  checkout_url: "https://gate.chip-in.asia/p/1",
  paid_at: null,
  cancelled_at: null,
  created_at: "2026-11-18T00:00:00Z",
  ...over,
});

function renderPanel() {
  render(
    <PrizePoolPanel orgId="org-1" tournamentId="t-1" />,
  );
}

describe("PrizePoolPanel", () => {
  it("says the tournament stays hidden until the pool is paid in", async () => {
    respond(20000);
    renderPanel();
    await waitFor(() => expect(screen.getByText(/stays hidden from players/)).toBeTruthy());
    expect(screen.getByText(/RM 300.00 still to come/)).toBeTruthy();
    expect(screen.queryByLabelText("Winner")).toBeNull();
  });

  it("says the tournament is listed once funded", async () => {
    respond(50000);
    renderPanel();
    await waitFor(() => expect(screen.getByText(/fully funded, so the tournament is listed/)).toBeTruthy());
  });

  it("lists each sponsor's request, hiding superseded ones that weren't paid", async () => {
    respond(5000, {
      fundings: [
        funding({}),
        funding({ id: "f-0", amount_cents: 30000, cancelled_at: "2026-11-17T00:00:00Z" }),
        funding({ id: "f-2", funder_name: "Ministry", amount_cents: 5000, status: "paid", checkout_url: null }),
      ],
    });
    renderPanel();
    await screen.findByText(/Acme · RM 450.00/);
    expect(screen.queryByText(/RM 300.00 ·|Acme · RM 300.00/)).toBeNull();
    expect(screen.getByText(/Ministry · RM 50.00/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry sending links" })).toBeNull();
  });

  it("warns about a sponsor with no address", async () => {
    respond(0, { missing: ["Ministry"] });
    renderPanel();
    await waitFor(() =>
      expect(screen.getByText(/No email address for Ministry/)).toBeTruthy(),
    );
  });

  it("retries a link that wasn't created", async () => {
    respond(0, { fundings: [funding({ checkout_url: null })] });
    renderPanel();
    await screen.findByText("Link not sent yet");
    fireEvent.click(screen.getByRole("button", { name: "Retry sending links" }));
    await waitFor(() => expect(screen.getByText("Sent 1 payment link.")).toBeTruthy());
    const post = mockFetch.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(post[0]).toBe("/api/v1/organizations/org-1/tournaments/t-1/prize-funding");
  });

  it("shows why the pool couldn't be loaded", async () => {
    mockFetch.mockResolvedValue({ ok: false, json: async () => ({ error: { message: "Access denied" } }) });
    renderPanel();
    await waitFor(() => expect(screen.getByText("Access denied")).toBeTruthy());
  });
});
