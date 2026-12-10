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
import WinnersPanel from "../WinnersPanel";
import type { PrizesJson } from "@/lib/tournaments/prize-funding";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const ORGANIZER_PRIZES: PrizesJson = {
  categories: [
    {
      name: "Open",
      entries: [
        { place: "1st", amount_cents: 30000 },
        { place: "2nd", amount_cents: 0 },
      ],
    },
  ],
  special: [{ name: "Best Junior", amount_cents: 0 }],
  distribution: "organizer",
};

const PLATFORM_PRIZES: PrizesJson = {
  ...ORGANIZER_PRIZES,
  distribution: "platform",
};

const PARTICIPANTS = [
  { user_id: "u1", name: "Aisyah Rahman", status: "confirmed" },
  { user_id: "u2", name: "Pending Player", status: "pending_payment" },
  { user_id: "u3", name: "Wei Jie Tan", status: "confirmed" },
];

const winner = (over: Record<string, unknown>) => ({
  id: "w-1",
  category: "Open",
  place: "2nd",
  user_id: "u1",
  winner_name: "Aisyah Rahman",
  entered_at: "2026-12-07T00:00:00Z",
  ...over,
});

const award = (over: Record<string, unknown>) => ({
  id: "a-1",
  tournament_id: "t-1",
  tournament_name: null,
  organization_name: null,
  user_id: "u3",
  winner_name: "Wei Jie Tan",
  category: "Open",
  place: "1st",
  amount_cents: 30000,
  settled_amount_cents: null,
  approval: "pending",
  status: "pending",
  rejection_reason: null,
  failure_reason: null,
  chip_receipt_url: null,
  entered_at: "2026-12-07T00:00:00Z",
  reviewed_at: null,
  withdrawn_at: null,
  forfeited_at: null,
  processed_at: null,
  payee_user_id: null,
  payee_reason: null,
  winner_bank_status: null,
  ...over,
});

function respond({ winners = [] as unknown[], awards = [] as unknown[] } = {}) {
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" || init?.method === "DELETE") {
      return { ok: true, json: async () => ({ data: { id: "new" } }) };
    }
    if (String(url).endsWith("/prize-awards")) {
      return { ok: true, json: async () => ({ data: { awards } }) };
    }
    return { ok: true, json: async () => ({ data: { winners } }) };
  });
}

function renderPanel({
  prizes = ORGANIZER_PRIZES,
  state = "open" as "open" | "final",
  canEnterPrizeAwards = true,
} = {}) {
  render(
    <WinnersPanel
      orgId="org-1"
      tournamentId="t-1"
      prizes={prizes}
      participants={PARTICIPANTS}
      results={
        state === "open"
          ? { state: "open", finalAfter: "2027-01-06" }
          : { state: "final" }
      }
      canEnterPrizeAwards={canEnterPrizeAwards}
    />,
  );
}

const posts = () =>
  mockFetch.mock.calls.filter(([, init]) => init?.method === "POST");

describe("WinnersPanel", () => {
  it("offers every declared prize, with or without money, and only confirmed players", async () => {
    respond();
    renderPanel();
    await screen.findByText("No winners entered yet.");
    const prize = screen.getByLabelText("Prize") as HTMLSelectElement;
    expect([...prize.options].map((o) => o.text)).toEqual([
      "Prize…",
      "Open — 1st (RM 300.00)",
      "Open — 2nd",
      "Best Junior",
    ]);
    const player = screen.getByLabelText("Winner") as HTMLSelectElement;
    expect([...player.options].map((o) => o.text)).toEqual([
      "Winner…",
      "Aisyah Rahman",
      "Wei Jie Tan",
    ]);
    expect(screen.getByText(/until 6 Jan 2027/)).toBeTruthy();
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/organizations/org-1/tournaments/t-1/winners",
    ]);
  });

  it("records an organizer-paid winner without an amount", async () => {
    respond();
    renderPanel();
    await screen.findByText("No winners entered yet.");
    fireEvent.change(screen.getByLabelText("Prize"), {
      target: { value: "Open|1st" },
    });
    expect(screen.queryByLabelText("Award amount in ringgit")).toBeNull();
    fireEvent.change(screen.getByLabelText("Winner"), {
      target: { value: "u1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter winner" }));

    await waitFor(() => expect(screen.getByText("Entered.")).toBeTruthy());
    const [url, init] = posts()[0];
    expect(url).toBe("/api/v1/organizations/org-1/tournaments/t-1/winners");
    expect(JSON.parse(init.body)).toEqual({
      user_id: "u1",
      category: "Open",
      place: "1st",
    });
  });

  it("asks for the prize and the winner", async () => {
    respond();
    renderPanel();
    await screen.findByText("No winners entered yet.");
    fireEvent.click(screen.getByRole("button", { name: "Enter winner" }));
    expect(screen.getByText("Choose the prize and the winner.")).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("won't offer a player who already holds a result or a live award", async () => {
    respond({ winners: [winner({})], awards: [award({})] });
    renderPanel({ prizes: PLATFORM_PRIZES });
    await screen.findByText(/Wei Jie Tan ·/);
    const player = screen.getByLabelText("Winner") as HTMLSelectElement;
    expect([...player.options].map((o) => [o.text, o.disabled])).toEqual([
      ["Winner…", false],
      ["Aisyah Rahman (already won a prize)", true],
      ["Wei Jie Tan (already won a prize)", true],
    ]);
  });

  it.each([
    ["rejected", { approval: "rejected" }],
    ["failed", { approval: "approved", status: "failed" }],
  ])("offers a player again once their award is %s", async (_, over) => {
    respond({ awards: [award(over)] });
    renderPanel({ prizes: PLATFORM_PRIZES });
    await screen.findByText(/Wei Jie Tan ·/);
    const player = screen.getByLabelText("Winner") as HTMLSelectElement;
    expect([...player.options].map((o) => [o.text, o.disabled])).toEqual([
      ["Winner…", false],
      ["Aisyah Rahman", false],
      ["Wei Jie Tan", false],
    ]);
  });

  it("sends a platform money prize through the prize award, with its amount", async () => {
    respond();
    renderPanel({ prizes: PLATFORM_PRIZES });
    await screen.findByText("No winners entered yet.");
    fireEvent.change(screen.getByLabelText("Prize"), {
      target: { value: "Open|1st" },
    });
    expect(
      (screen.getByLabelText("Award amount in ringgit") as HTMLInputElement)
        .value,
    ).toBe("300.00");
    fireEvent.change(screen.getByLabelText("Award amount in ringgit"), {
      target: { value: "150" },
    });
    fireEvent.change(screen.getByLabelText("Winner"), {
      target: { value: "u3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter winner" }));

    await waitFor(() =>
      expect(screen.getByText(/MY Chess Tour will check it/)).toBeTruthy(),
    );
    const [url, init] = posts()[0];
    expect(url).toBe(
      "/api/v1/organizations/org-1/tournaments/t-1/prize-awards",
    );
    expect(JSON.parse(init.body)).toEqual({
      user_id: "u3",
      category: "Open",
      place: "1st",
      amount_cents: 15000,
    });
  });

  it("records a platform tournament's trophy as a result", async () => {
    respond();
    renderPanel({ prizes: PLATFORM_PRIZES });
    await screen.findByText("No winners entered yet.");
    fireEvent.change(screen.getByLabelText("Prize"), {
      target: { value: "Best Junior|" },
    });
    fireEvent.change(screen.getByLabelText("Winner"), {
      target: { value: "u1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter winner" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe(
      "/api/v1/organizations/org-1/tournaments/t-1/winners",
    );
    expect(JSON.parse(posts()[0][1].body).place).toBeNull();
  });

  it("keeps a platform money prize to the owner", async () => {
    respond();
    renderPanel({ prizes: PLATFORM_PRIZES, canEnterPrizeAwards: false });
    await screen.findByText("No winners entered yet.");
    const option = screen.getByRole("option", {
      name: /Open — 1st/,
    }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(option.text).toContain("owner only");
  });

  it("lists results and awards under their prize, and removes a result", async () => {
    respond({
      winners: [
        winner({}),
        winner({ id: "w-2", user_id: "u3", winner_name: "Wei Jie Tan" }),
      ],
      awards: [award({})],
    });
    renderPanel({ prizes: PLATFORM_PRIZES });
    await screen.findByText(/Wei Jie Tan · RM 300.00/);
    expect(screen.getByText("Awaiting review")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Withdraw the award to Wei Jie Tan" }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Aisyah Rahman as a winner of Open — 2nd",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByText(/Removed. You can enter the right player/),
      ).toBeTruthy(),
    );
    const del = mockFetch.mock.calls.find(
      ([, init]) => init?.method === "DELETE",
    )!;
    expect(del[0]).toBe(
      "/api/v1/organizations/org-1/tournaments/t-1/winners/w-1",
    );
  });

  it("withdraws an award awaiting review", async () => {
    respond({ awards: [award({})] });
    renderPanel({ prizes: PLATFORM_PRIZES });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Withdraw the award to Wei Jie Tan",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByText(/Withdrawn. You can enter the corrected/),
      ).toBeTruthy(),
    );
    expect(posts()[0][0]).toBe(
      "/api/v1/organizations/org-1/tournaments/t-1/prize-awards/a-1/withdraw",
    );
  });

  it("shows why an entry was refused", async () => {
    respond();
    const base = mockFetch.getMockImplementation()!;
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return {
          ok: false,
          json: async () => ({
            error: { message: "The winner must be a confirmed participant." },
          }),
        };
      }
      return base(url, init);
    });
    renderPanel();
    await screen.findByText("No winners entered yet.");
    fireEvent.change(screen.getByLabelText("Prize"), {
      target: { value: "Open|2nd" },
    });
    fireEvent.change(screen.getByLabelText("Winner"), {
      target: { value: "u1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter winner" }));
    await waitFor(() =>
      expect(
        screen.getByText("The winner must be a confirmed participant."),
      ).toBeTruthy(),
    );
  });

  it("is read-only once the results are final", async () => {
    respond({ winners: [winner({})] });
    renderPanel({ state: "final" });
    await screen.findByText("Aisyah Rahman");
    expect(screen.getByText(/The results are final/)).toBeTruthy();
    expect(screen.queryByLabelText("Prize")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
  });

  it("shows why the winners couldn't be loaded", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: { message: "Access denied" } }),
    });
    renderPanel();
    await waitFor(() => expect(screen.getByText("Access denied")).toBeTruthy());
  });
});
