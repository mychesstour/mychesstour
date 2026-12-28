// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import WinnersTab from "../WinnersTab";

afterEach(cleanup);

describe("WinnersTab", () => {
  it("lists each prize with its winner and, where it has cash, the amount", () => {
    render(
      <WinnersTab
        winners={[
          {
            prize_id: "p1",
            category: "Open",
            placement: 1,
            cash_cents: 30000,
            winner: { player_id: "u1", name: "Aisyah Rahman" },
          },
          {
            prize_id: "p2",
            category: "Best Junior",
            placement: null,
            cash_cents: null,
            winner: { player_id: "u3", name: "Arjun Kumar" },
          },
        ]}
      />,
    );
    const [open, junior] = screen
      .getAllByRole("listitem")
      .filter((li) => li.classList.contains("card"));
    expect(within(open).getByText("Open — 1st")).toBeTruthy();
    expect(within(open).getByText("RM300.00")).toBeTruthy();
    expect(within(open).getByText("Aisyah Rahman")).toBeTruthy();
    expect(within(junior).getByText("Best Junior")).toBeTruthy();
    expect(within(junior).queryByText(/RM|Free/)).toBeNull();
    expect(within(junior).getByText("Arjun Kumar")).toBeTruthy();
  });

  it("says when the winner's account is gone", () => {
    render(
      <WinnersTab
        winners={[
          {
            prize_id: "p1",
            category: "Open",
            placement: 1,
            cash_cents: null,
            winner: null,
          },
        ]}
      />,
    );
    expect(screen.getByText("Deleted player")).toBeTruthy();
  });
});
