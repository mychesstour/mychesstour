// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import WinnersTab from "../WinnersTab";

afterEach(cleanup);

describe("WinnersTab", () => {
  it("lists each prize with its winners and, where declared, the prize money", () => {
    render(
      <WinnersTab
        winners={[
          {
            key: "Open|1st",
            category: "Open",
            place: "1st",
            amount_cents: 30000,
            winners: [
              { player_id: "u1", name: "Aisyah Rahman" },
              { player_id: "u2", name: "Wei Jie Tan" },
            ],
          },
          {
            key: "Best Junior|",
            category: "Best Junior",
            place: null,
            amount_cents: 0,
            winners: [{ player_id: "u3", name: "Arjun Kumar" }],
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
    expect(within(open).getByText("Wei Jie Tan")).toBeTruthy();
    expect(within(junior).getByText("Best Junior")).toBeTruthy();
    expect(within(junior).queryByText(/RM|Free/)).toBeNull();
    expect(within(junior).getByText("Arjun Kumar")).toBeTruthy();
  });
});
