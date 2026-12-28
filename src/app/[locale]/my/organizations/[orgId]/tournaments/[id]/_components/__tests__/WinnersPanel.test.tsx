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
import { prizeCategory, prizeRow } from "@/test/prizes";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const PRIZES = [
  prizeCategory({
    prizes: [
      prizeRow({ id: "open-1" }),
      prizeRow({
        id: "open-2",
        placement: 2,
        cash_cents: null,
        items: ["medal"],
      }),
    ],
  }),
  prizeCategory({
    id: "junior",
    name: "Best Junior",
    sort_order: 1,
    prizes: [
      prizeRow({
        id: "junior-1",
        placement: null,
        cash_cents: null,
        items: ["trophy"],
      }),
    ],
  }),
];

const PARTICIPANTS = [
  {
    player_id: "u1",
    name: "Aisyah Rahman",
    is_oku: false,
    status: "confirmed",
    charged_back: false,
  },
  {
    player_id: "u2",
    name: "Pending Player",
    is_oku: true,
    status: "pending_payment",
    charged_back: false,
  },
  {
    player_id: "u3",
    name: "Wei Jie Tan",
    is_oku: true,
    status: "confirmed",
    charged_back: false,
  },
  {
    player_id: "u4",
    name: "Charged Back",
    is_oku: false,
    status: "confirmed",
    charged_back: true,
  },
];

const winner = (over: Record<string, unknown>) => ({
  prize_id: "open-2",
  player_id: "u1",
  winner_name: "Aisyah Rahman",
  winner_entered_at: "2026-12-07T00:00:00Z",
  ...over,
});

function respond({ winners = [] as unknown[] } = {}) {
  mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST" || init?.method === "DELETE") {
      return { ok: true, json: async () => ({ data: { id: "new" } }) };
    }
    return { ok: true, json: async () => ({ data: { winners } }) };
  });
}

function renderPanel({
  prizes = PRIZES,
  state = "open" as "open" | "final",
  participants = PARTICIPANTS,
} = {}) {
  render(
    <WinnersPanel
      orgId="org-1"
      tournamentId="t-1"
      prizes={prizes}
      participants={participants}
      results={
        state === "open"
          ? { state: "open", finalAfter: "2027-01-06" }
          : { state: "final" }
      }
    />,
  );
}

const posts = () =>
  mockFetch.mock.calls.filter(([, init]) => init?.method === "POST");

describe("WinnersPanel", () => {
  it("says when a winner's account is gone, with nothing to remove", async () => {
    respond({ winners: [winner({ player_id: null, winner_name: null })] });
    renderPanel();
    expect(await screen.findByText("Deleted player")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("offers every prize, with or without cash, and only confirmed players", async () => {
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

  it("records a winner", async () => {
    respond();
    renderPanel();
    await screen.findByText("No winners entered yet.");
    fireEvent.change(screen.getByLabelText("Prize"), {
      target: { value: "open-1" },
    });
    fireEvent.change(screen.getByLabelText("Winner"), {
      target: { value: "u1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter winner" }));

    await waitFor(() => expect(screen.getByText("Entered.")).toBeTruthy());
    const [url, init] = posts()[0];
    expect(url).toBe("/api/v1/organizations/org-1/tournaments/t-1/winners");
    expect(JSON.parse(init.body)).toEqual({
      player_id: "u1",
      prize_id: "open-1",
    });
  });

  describe("an OKU prize", () => {
    const OKU_PRIZES = [
      ...PRIZES,
      prizeCategory({
        id: "oku",
        name: "Best Player with a Card",
        sort_order: 2,
        is_oku: true,
        prizes: [prizeRow({ id: "oku-1", placement: null })],
      }),
    ];
    const choose = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const names = () =>
      [...(screen.getByLabelText("Winner") as HTMLSelectElement).options].map(
        (o) => o.text,
      );

    it("lists only confirmed players with an approved card", async () => {
      respond();
      renderPanel({ prizes: OKU_PRIZES });
      await screen.findByText("No winners entered yet.");
      choose("Winner", "u1");
      choose("Prize", "oku-1");
      expect(names()).toEqual(["Winner…", "Wei Jie Tan"]);
      expect((screen.getByLabelText("Winner") as HTMLSelectElement).value).toBe(
        "",
      );
      expect(
        screen.getByText(/only players with an approved OKU card are listed/),
      ).toBeTruthy();

      choose("Prize", "open-1");
      expect(names()).toEqual(["Winner…", "Aisyah Rahman", "Wei Jie Tan"]);
      expect(screen.queryByText(/This is an OKU prize/)).toBeNull();
    });

    it("says so when nobody qualifies", async () => {
      respond();
      renderPanel({
        prizes: OKU_PRIZES,
        participants: PARTICIPANTS.map((p) => ({ ...p, is_oku: false })),
      });
      await screen.findByText("No winners entered yet.");
      choose("Prize", "oku-1");
      expect(names()).toEqual(["Winner…"]);
      expect(
        screen.getByText(/no confirmed player has an approved OKU card/),
      ).toBeTruthy();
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

  it("lists each prize's winner, offers only prizes still open, and removes a winner", async () => {
    respond({
      winners: [
        winner({}),
        winner({
          prize_id: "junior-1",
          player_id: "u3",
          winner_name: "Wei Jie Tan",
        }),
      ],
    });
    renderPanel();
    await screen.findByText("Wei Jie Tan");
    const prize = screen.getByLabelText("Prize") as HTMLSelectElement;
    expect([...prize.options].map((o) => o.text)).toEqual([
      "Prize…",
      "Open — 1st (RM 300.00)",
    ]);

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
      "/api/v1/organizations/org-1/tournaments/t-1/winners/open-2",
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
      target: { value: "open-2" },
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
