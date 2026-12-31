// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { prizeCategory } from "@/test/prizes";
import TournamentManageClient from "../TournamentManageClient";
import {
  addCalendarDays,
  getTodayInTimeZone,
} from "@/lib/tournaments/datetime";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../WinnersPanel", () => ({
  default: ({ results }: { results: { state: string } }) => (
    <div>Winners panel ({results.state})</div>
  ),
}));

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const TOUR_ID = "22222222-2222-4222-8222-222222222222";

const TOURNAMENT = {
  id: TOUR_ID,
  name: "KL Open Rapid",
  status: "draft" as const,
  start_date: "2099-09-01",
  end_date: "2099-09-02",
  timezone: "Asia/Kuala_Lumpur",
  registration_deadline: null,
  registration_closed_at: null,
  venue: { name: "KL Convention Centre", state: "W.P. Kuala Lumpur" },
  format: { type: "rapid" },
  max_participants: 64,
  organization: { id: ORG_ID, name: "KL Chess Club" },
};

const PARTICIPANTS = [
  {
    index: 1,
    id: "reg-1",
    player_id: "user-1",
    is_oku: false,
    name: "Ahmad Ali",
    fide_id: 123456,
    fide_rating_verified: true,
    rating: 1800,
    national_rating_id: null,
    national_rating_verified: false,
    tier: "standard",
    status: "confirmed",
    charged_back: false,
    registered_at: "2099-08-01T02:00:00Z",
  },
];

function renderClient(
  viewer?: "organizer" | "admin",
  tournament: React.ComponentProps<
    typeof TournamentManageClient
  >["tournament"] = TOURNAMENT,
  participants: React.ComponentProps<
    typeof TournamentManageClient
  >["participants"] = PARTICIPANTS,
) {
  return render(
    <TournamentManageClient
      orgId={ORG_ID}
      tournament={tournament}
      stats={{ total: 1, confirmed: 1, pending: 0 }}
      participants={participants}
      cancellationPending={false}
      viewer={viewer}
    />,
  );
}

afterEach(cleanup);

describe("TournamentManageClient", () => {
  it("offers the organizer edit and publish actions on a draft", () => {
    renderClient();

    expect(screen.getByText("← Back to Dashboard").getAttribute("href")).toBe(
      `/my/organizations/${ORG_ID}`,
    );
    expect(screen.getByText("Edit Tournament")).toBeTruthy();
    expect(screen.getByRole("button", { name: /publish/i })).toBeTruthy();
    expect(screen.queryByText(/Organized by/)).toBeNull();
  });

  it("marks a participant whose national rating ID isn't confirmed", () => {
    renderClient("organizer", TOURNAMENT, [
      { ...PARTICIPANTS[0], national_rating_id: 261200098 },
    ]);
    expect(
      screen.getByText("National rating ID 261200098, not confirmed yet"),
    ).toBeTruthy();
  });

  it("marks a participant's unconfirmed FIDE ID, and finds them by it", () => {
    renderClient(undefined, TOURNAMENT, [
      { ...PARTICIPANTS[0], fide_id: 35700001, fide_rating_verified: false },
    ]);
    fireEvent.change(screen.getByPlaceholderText(/search/i), {
      target: { value: "35700001" },
    });
    expect(screen.getByText("35700001")).toBeTruthy();
    expect(screen.getByText("not confirmed yet")).toBeTruthy();
  });

  it("shows the admin the roster read-only, without organizer actions", () => {
    renderClient("admin");

    expect(
      screen.getByText("← Back to Admin Dashboard").getAttribute("href"),
    ).toBe("/admin/dashboard");
    expect(screen.getByText("Organized by KL Chess Club")).toBeTruthy();
    expect(screen.getByText("Ahmad Ali")).toBeTruthy();
    expect(screen.getByText(/1 Aug 2099/)).toBeTruthy();
    expect(screen.queryByText("Edit Tournament")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the organizer one export of the roster", () => {
    renderClient();

    const link = screen.getByRole("link", { name: /export/i });
    expect(link.textContent).toBe("Export");
    expect(link.getAttribute("href")).toBe(
      `/api/v1/organizations/${ORG_ID}/tournaments/${TOUR_ID}/participants/export`,
    );
    expect(link.hasAttribute("download")).toBe(true);
    expect(
      screen.getByText(/You can export this list until 4 Sept? 2099/),
    ).toBeTruthy();
  });

  it.each([
    ["the 2nd day after the tournament", -2, true],
    ["the 3rd day after the tournament", -3, false],
  ])(
    "on %s, keeps the players and offers the export: %#",
    (_when, daysAfter, offered) => {
      const endDate = addCalendarDays(
        getTodayInTimeZone("Asia/Kuala_Lumpur"),
        daysAfter,
      );
      renderClient(undefined, {
        ...TOURNAMENT,
        status: "published",
        start_date: endDate,
        end_date: endDate,
      });

      expect(screen.getByText("Ahmad Ali")).toBeTruthy();
      expect(screen.queryByRole("link", { name: /export/i }) !== null).toBe(
        offered,
      );
      expect(screen.queryByText(/The export closed after/) !== null).toBe(
        !offered,
      );
    },
  );

  // The export endpoint is for the organization's owners and admins.
  it("doesn't offer the admin an export", () => {
    renderClient("admin");
    expect(screen.queryByRole("link", { name: /export/i })).toBeNull();
    expect(screen.queryByText(/export this list/)).toBeNull();
  });

  it("offers no export before anyone has registered", () => {
    render(
      <TournamentManageClient
        orgId={ORG_ID}
        tournament={TOURNAMENT}
        stats={{ total: 0, confirmed: 0, pending: 0 }}
        participants={[]}
        cancellationPending={false}
      />,
    );
    expect(screen.queryByRole("link", { name: /export/i })).toBeNull();
  });

  it("hides Edit while a published tournament is under way", () => {
    const today = getTodayInTimeZone(TOURNAMENT.timezone);
    renderClient("organizer", {
      ...TOURNAMENT,
      status: "published",
      start_date: today,
      end_date: today,
    });
    expect(screen.queryByText("Edit Tournament")).toBeNull();
  });

  it("hides Edit once the tournament has ended", () => {
    renderClient("organizer", {
      ...TOURNAMENT,
      status: "published",
      start_date: "2020-01-01",
      end_date: "2020-01-02",
    });
    expect(screen.queryByText("Edit Tournament")).toBeNull();
  });

  it("hides Edit on a cancelled tournament", () => {
    renderClient("organizer", { ...TOURNAMENT, status: "cancelled" });
    expect(screen.queryByText("Edit Tournament")).toBeNull();
  });
});

describe("TournamentManageClient charged-back players", () => {
  it.each(["organizer", "admin"] as const)(
    "marks them as not eligible for the %s",
    (viewer) => {
      render(
        <TournamentManageClient
          orgId={ORG_ID}
          tournament={TOURNAMENT}
          stats={{ total: 2, confirmed: 1, pending: 0 }}
          participants={[
            ...PARTICIPANTS,
            {
              ...PARTICIPANTS[0],
              index: 2,
              id: "reg-2",
              name: "Siti Aminah",
              charged_back: true,
            },
          ]}
          cancellationPending={false}
          viewer={viewer}
        />,
      );
      const siti = screen.getByText("Siti Aminah").closest("tr");
      const ahmad = screen.getByText("Ahmad Ali").closest("tr");
      expect(siti?.textContent).toContain("Not eligible");
      expect(siti?.textContent).not.toContain("Confirmed");
      expect(ahmad?.textContent).toContain("Confirmed");
      expect(screen.getByText(/1 player isn't eligible to play/)).toBeTruthy();
    },
  );
});

describe("TournamentManageClient chargebacks", () => {
  function renderWithChargebacks(
    chargebacks: React.ComponentProps<
      typeof TournamentManageClient
    >["chargebacks"],
  ) {
    return render(
      <TournamentManageClient
        orgId={ORG_ID}
        tournament={TOURNAMENT}
        stats={{ total: 1, confirmed: 1, pending: 0 }}
        participants={PARTICIPANTS}
        cancellationPending={false}
        chargebacks={chargebacks}
      />,
    );
  }

  it("lists each chargeback with its players, amount, state and date", () => {
    renderWithChargebacks([
      {
        id: 1,
        player_names: ["Ahmad Ali", "Siti Aminah"],
        amount_cents: 20000,
        status: "open",
        opened_at: "2099-08-10T02:00:00Z",
        shortfall_cents: 0,
      },
      {
        id: 2,
        player_names: ["Lim Wei"],
        amount_cents: 10000,
        status: "reversed",
        opened_at: "2099-08-12T02:00:00Z",
        shortfall_cents: 0,
      },
    ]);

    expect(screen.getByText("Chargebacks (2)")).toBeTruthy();
    expect(screen.getByText("Ahmad Ali, Siti Aminah")).toBeTruthy();
    expect(screen.getByText("RM 200.00")).toBeTruthy();
    expect(screen.getByText("Disputed")).toBeTruthy();
    expect(screen.getByText("Reversed")).toBeTruthy();
    expect(screen.getByText("10 Aug 2099")).toBeTruthy();
    expect(screen.getByText(/payouts for this tournament are on hold/)).toBeTruthy();
    expect(screen.queryByText(/owed back/)).toBeNull();
  });

  it("says what the organizer owes back after a payout", () => {
    renderWithChargebacks([
      {
        id: 1,
        player_names: ["Ahmad Ali"],
        amount_cents: 10000,
        status: "lost",
        opened_at: "2099-08-10T02:00:00Z",
        shortfall_cents: 9200,
      },
    ]);

    expect(screen.getByText("Final")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(
      /already been paid RM 92\.00 more than this tournament has now earned/,
    );
  });

  it("shows nothing without chargebacks", () => {
    renderWithChargebacks([]);
    expect(screen.queryByText(/Chargebacks/)).toBeNull();
  });
});

describe("TournamentManageClient refunds", () => {
  const CANCELLED = { ...TOURNAMENT, status: "cancelled" as const };

  function renderWithRefunds(
    refunds: React.ComponentProps<typeof TournamentManageClient>["refunds"],
  ) {
    return render(
      <TournamentManageClient
        orgId={ORG_ID}
        tournament={CANCELLED}
        stats={{ total: 1, confirmed: 1, pending: 0 }}
        participants={PARTICIPANTS}
        cancellationPending={false}
        refunds={refunds}
      />,
    );
  }

  it("lists each refund with its amount, state and date, and totals by state", () => {
    renderWithRefunds([
      {
        id: 1,
        player_name: "Ahmad Ali",
        amount_cents: 5500,
        state: "refunded",
        paid_twice: false,
        note: "Fee set too high",
        created_at: "2099-08-10T00:00:00Z",
        processed_at: "2099-08-11T02:00:00Z",
      },
      {
        id: 2,
        player_name: "Siti Aminah",
        amount_cents: 4000,
        state: "failed",
        paid_twice: true,
        note: null,
        created_at: "2099-08-10T00:00:00Z",
        processed_at: null,
      },
    ]);

    expect(screen.getByText("Refunds (2)")).toBeTruthy();
    expect(screen.getByText("Siti Aminah")).toBeTruthy();
    expect(screen.getAllByText("Paid twice. The entry stays.")).toHaveLength(1);
    expect(screen.getByText("RM 55.00")).toBeTruthy();
    expect(screen.getByText("Refunded")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("11 Aug 2099")).toBeTruthy();
    expect(screen.getByText(/RM 55\.00 refunded · RM 40\.00 failed\./)).toBeTruthy();
    expect(screen.getByText(/still owed to the player/)).toBeTruthy();
    expect(
      screen.getByText(
        /MY Chess Tour gives up its commission on the money returned\./,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Part of the fee. The entry stays. Reason: Fee set too high",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/platform fee/)).toBeNull();
  });

  it("shows the commission rate a published tournament was fixed at", () => {
    renderClient("organizer", {
      ...TOURNAMENT,
      status: "published",
      commission_rate: 7.5,
    });
    expect(screen.getByText("Commission")).toBeTruthy();
    expect(screen.getByText("7.5%")).toBeTruthy();
    expect(screen.getByText("Fixed when published")).toBeTruthy();
  });

  it("shows no commission rate on a draft, whose rate isn't fixed yet", () => {
    renderClient("organizer", { ...TOURNAMENT, commission_rate: null });
    expect(screen.queryByText("Fixed when published")).toBeNull();
  });

  it.each([
    ["the viewer can't see refunds", null],
    ["there are none", []],
  ])("shows no refunds section when %s", (_label, refunds) => {
    renderWithRefunds(refunds);

    expect(screen.queryByText(/^Refunds \(/)).toBeNull();
  });
  describe("the Winners section", () => {
    const today = getTodayInTimeZone(TOURNAMENT.timezone);
    const ended = (endOffset: number, over = {}) => ({
      ...TOURNAMENT,
      status: "published" as const,
      start_date: addCalendarDays(today, endOffset - 1),
      end_date: addCalendarDays(today, endOffset),
      prizes: [prizeCategory()],
      ...over,
    });

    it("opens on the last day of play of a published tournament with prizes", () => {
      renderClient("organizer", ended(0));
      expect(screen.getByText("Winners panel (open)")).toBeTruthy();
    });

    it("stays read-only once the results are final", () => {
      renderClient("organizer", ended(-3));
      expect(screen.getByText("Winners panel (final)")).toBeTruthy();
    });

    it.each([
      ["before the last day of play", ended(1)],
      ["without declared prizes", ended(-1, { prizes: [] })],
      ["on a cancelled tournament", ended(-1, { status: "cancelled" })],
    ])("is hidden %s", (_label, tournament) => {
      renderClient("organizer", tournament);
      expect(screen.queryByText(/Winners panel/)).toBeNull();
    });

    it("is not part of the admin's read-only view", () => {
      renderClient("admin", ended(-1));
      expect(screen.queryByText(/Winners panel/)).toBeNull();
    });
  });
});
