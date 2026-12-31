// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import RegistrationsClient from "../RegistrationsClient";
import type { PlayerRegistration } from "../../types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

afterEach(cleanup);

function registration(
  overrides: Partial<PlayerRegistration> & {
    tournamentStatus?: string;
  } = {},
): PlayerRegistration {
  const { tournamentStatus = "published", ...rest } = overrides;
  return {
    id: "reg-1",
    participant: null,
    tournament: {
      id: "t1",
      slug: "kl-open",
      name: "KL Open",
      start_date: "2099-03-15",
      end_date: "2099-03-15",
      timezone: "Asia/Kuala_Lumpur",
      venue_name: "KLCC",
      venue_state: "Kuala Lumpur",
      format: { type: "rapid", system: "swiss", rounds: 7 } as PlayerRegistration["tournament"]["format"],
      time_control: { base_minutes: 10, increment_seconds: 5, delay_seconds: 0 } as PlayerRegistration["tournament"]["time_control"],
      status: tournamentStatus,
    },
    tier: "standard",
    entry_fee_cents: 5000,
    status: "confirmed",
    cancellation_reason: null,
    created_at: "2026-02-22T12:00:00Z",
    confirmed_at: "2026-02-22T12:01:30Z",
    paid_with: [],
    refunds: [],
    ...rest,
  };
}

function openCancelledTab() {
  fireEvent.click(screen.getByRole("button", { name: /Cancelled/ }));
}

describe("RegistrationsClient", () => {
  it.each([
    [0, 0, "90 min"],
    [30, 0, "90 min + 30 sec"],
    [0, 10, "90 min + 10 sec delay"],
    [30, 10, "90 min + 30 sec + 10 sec delay"],
  ])(
    "shows increment %i and delay %i as %s",
    (increment_seconds, delay_seconds, text) => {
      const entry = registration();
      entry.tournament.time_control = {
        base_minutes: 90,
        increment_seconds,
        delay_seconds,
      };
      render(<RegistrationsClient registrations={[entry]} />);
      const line = screen.getByText(/KLCC/).textContent;
      expect(line?.endsWith(` · ${text}`)).toBe(true);
    },
  );

  it("files a confirmed entry in a cancelled tournament under Cancelled, not Upcoming", () => {
    render(
      <RegistrationsClient
        registrations={[registration({ tournamentStatus: "cancelled" })]}
      />,
    );

    expect(screen.queryByText("KL Open")).toBeNull();
    openCancelledTab();
    expect(screen.getByText("KL Open")).toBeTruthy();
    expect(screen.getByText("Tournament Cancelled")).toBeTruthy();
    expect(screen.queryByText("Confirmed")).toBeNull();
  });

  it("labels a registration cancelled for a failed payment as Payment Failed", () => {
    render(
      <RegistrationsClient
        registrations={[
          registration({
            status: "cancelled",
            cancellation_reason: "payment_failed",
          }),
          registration({
            id: "reg-2",
            status: "cancelled",
            cancellation_reason: "payment_expired",
            tournament: { ...registration().tournament, name: "Penang Open" },
          }),
        ]}
      />,
    );

    openCancelledTab();
    expect(screen.getByText("Payment Failed")).toBeTruthy();
    expect(screen.getByText("Penang Open")).toBeTruthy();
    expect(screen.queryAllByText("Payment Failed")).toHaveLength(1);
  });

  it("shows a refund that is still processing", () => {
    render(
      <RegistrationsClient
        registrations={[
          registration({
            tournamentStatus: "cancelled",
            refunds: [
              {
                state: "processing",
                amount_cents: 5500,
                created_at: "2026-03-10T00:00:00Z",
                processed_at: null,
                note: null,
              },
            ],
          }),
        ]}
      />,
    );
    openCancelledTab();

    expect(screen.getByText("Refund of RM 55.00 processing")).toBeTruthy();
  });

  it("shows a completed refund with its amount and date", () => {
    render(
      <RegistrationsClient
        registrations={[
          registration({
            tournamentStatus: "cancelled",
            refunds: [
              {
                state: "refunded",
                amount_cents: 5500,
                created_at: "2026-03-10T00:00:00Z",
                processed_at: "2026-03-11T02:00:00Z",
                note: null,
              },
            ],
          }),
        ]}
      />,
    );
    openCancelledTab();

    expect(screen.getByText("Refunded RM 55.00 on 11 Mar 2026 (MYT)")).toBeTruthy();
  });

  it("lists every refund of the fee, with the reason for a partial one", () => {
    const refund = {
      state: "refunded" as const,
      created_at: "2026-03-10T00:00:00Z",
      processed_at: "2026-03-11T02:00:00Z",
    };
    render(
      <RegistrationsClient
        registrations={[
          registration({
            tournamentStatus: "cancelled",
            refunds: [
              { ...refund, amount_cents: 3000, note: "Fee set too high" },
              {
                ...refund,
                amount_cents: 5000,
                note: null,
                created_at: "2026-03-20T00:00:00Z",
              },
            ],
          }),
        ]}
      />,
    );
    openCancelledTab();

    expect(screen.getByText(/Refunded RM 30\.00/)).toBeTruthy();
    expect(screen.getByText(/Refunded RM 50\.00/)).toBeTruthy();
    expect(screen.getAllByText(/Part of the entry fee/)).toHaveLength(1);
    expect(
      screen.getByText("Part of the entry fee. Reason: Fee set too high"),
    ).toBeTruthy();
  });

  it("tells the player who to contact when the refund failed", () => {
    render(
      <RegistrationsClient
        registrations={[
          registration({
            tournamentStatus: "cancelled",
            refunds: [
              {
                state: "failed",
                amount_cents: 5500,
                created_at: "2026-03-10T00:00:00Z",
                processed_at: null,
                note: null,
              },
            ],
          }),
        ]}
      />,
    );
    openCancelledTab();

    expect(screen.getByText(/could not be completed/).textContent).toContain(
      "support@mychesstour.com",
    );
  });

  it("lists Past by most recent end_date, not start_date", () => {
    const pastEvent = (
      id: string,
      name: string,
      start: string,
      end: string,
    ) => {
      const reg = registration({ id });
      const tournament = { ...reg.tournament, name, start_date: start };
      return { ...reg, tournament: { ...tournament, end_date: end } };
    };
    render(
      <RegistrationsClient
        registrations={[
          pastEvent("r1", "Weekend Blitz", "2020-01-05", "2020-01-05"),
          pastEvent("r2", "Ten-Day Classical", "2020-01-01", "2020-01-10"),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Past/ }));

    const names = screen
      .getAllByRole("heading", { level: 4 })
      .map((h) => h.textContent);
    expect(names).toEqual(["Ten-Day Classical", "Weekend Blitz"]);
  });

  it("files an event being played today under Ongoing, finishing soonest first", () => {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kuala_Lumpur",
    }).format(new Date());
    const running = (id: string, name: string, end: string) => {
      const reg = registration({ id });
      const tournament = { ...reg.tournament, name, start_date: "2020-01-01" };
      return { ...reg, tournament: { ...tournament, end_date: end } };
    };
    render(
      <RegistrationsClient
        registrations={[
          running("r1", "Long Classical", "2099-12-31"),
          running("r2", "Final Day Rapid", today),
          registration({ id: "r3" }),
        ]}
      />,
    );
    // Opens on Ongoing without a click, since the player has one running.
    const names = screen
      .getAllByRole("heading", { level: 4 })
      .map((h) => h.textContent);
    expect(names).toEqual(["Final Day Rapid", "Long Classical"]);
  });

  it("opens on Upcoming when nothing is running", () => {
    render(<RegistrationsClient registrations={[registration()]} />);

    expect(screen.getByText("KL Open")).toBeTruthy();
  });

  it("labels a dependent's registration with the player's name", () => {
    render(
      <RegistrationsClient
        registrations={[
          registration({ id: "mine" }),
          registration({
            id: "theirs",
            participant: { id: "dep-1", name: "Aina Rahman" },
          }),
        ]}
      />,
    );

    expect(screen.getAllByText("KL Open")).toHaveLength(2);
    expect(screen.getAllByText(/^For /)).toHaveLength(1);
    expect(screen.getByText("For Aina Rahman")).toBeTruthy();
  });

  it("says which registrations were paid for together", () => {
    render(
      <RegistrationsClient
        registrations={[
          registration({ id: "mine", paid_with: ["Aina Rahman"] }),
          registration({
            id: "theirs",
            participant: { id: "dep-1", name: "Aina Rahman" },
            paid_with: ["you"],
          }),
        ]}
      />,
    );

    expect(screen.getByText("Paid together with Aina Rahman")).toBeTruthy();
    expect(screen.getByText("Paid together with you")).toBeTruthy();
  });

  it("says the list couldn't load instead of showing it empty", () => {
    render(<RegistrationsClient registrations={null} />);

    expect(screen.getByRole("alert").textContent).toMatch(
      /couldn.t load your tournaments/,
    );
    expect(screen.queryByRole("button", { name: /Upcoming/ })).toBeNull();
    expect(screen.queryByText(/No upcoming tournaments/)).toBeNull();
  });

  it("shows the empty state when the load worked and there's nothing", () => {
    render(<RegistrationsClient registrations={[]} />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/No upcoming tournaments/)).toBeTruthy();
  });
});

describe("RegistrationsClient reschedules", () => {
  const card = (
    over: Partial<NonNullable<PlayerRegistration["reschedule"]>>,
  ) =>
    render(
      <RegistrationsClient
        registrations={[
          registration({
            reschedule: {
              old_start_date: "2099-02-01",
              old_end_date: "2099-02-01",
              new_start_date: "2099-03-15",
              new_end_date: "2099-03-15",
              choice_deadline: "2099-01-17T04:00:00Z",
              choice: null,
              open: true,
              refundable: true,
              paid_by_me: false,
              ...over,
            },
          }),
        ]}
      />,
    );

  it("says the payer decides, and by when, to a player who didn't pay", () => {
    card({});
    expect(screen.getByText(/^Moved from 1 Feb 2099/)).toBeTruthy();
    expect(
      screen.getByText(/^The person who paid chooses, by 17 Jan 2099/),
    ).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it.each([
    ["the payer, whose form is above the list", { paid_by_me: true }],
    ["a closed window", { open: false }],
    ["an entry with nothing to refund", { refundable: false }],
  ])("only notes the move for %s", (_who, over) => {
    card(over);
    expect(screen.getByText(/^Moved from 1 Feb 2099/)).toBeTruthy();
    expect(screen.queryByText(/The person who paid/)).toBeNull();
  });

  it.each([
    ["keep", "The person who paid chose to keep this place."],
    ["refund", "The person who paid chose a refund."],
  ] as const)("shows that the payer chose %s", (choice, text) => {
    card({ choice, open: false });
    expect(screen.getByText(text)).toBeTruthy();
  });
});
