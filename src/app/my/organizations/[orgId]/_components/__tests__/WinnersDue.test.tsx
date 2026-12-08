// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import WinnersDue from "../WinnersDue";

afterEach(cleanup);

const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";

describe("WinnersDue", () => {
  it("prompts for each tournament's winners and links to its Winners section", () => {
    render(
      <WinnersDue
        organizationId={ORG_ID}
        tournaments={[
          {
            tournament_id: "t-1",
            name: "Merdeka Open",
            end_date: "2026-12-06",
            platform_prizes: false,
          },
          {
            tournament_id: "t-2",
            name: "KL Rapid",
            end_date: "2026-12-01",
            platform_prizes: true,
          },
        ]}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Winners to enter" }),
    ).toBeTruthy();
    expect(screen.getByText("Enter the winners of Merdeka Open")).toBeTruthy();
    expect(screen.getByText("Finished 6 Dec 2026")).toBeTruthy();
    expect(
      screen.getByText(
        "Finished 1 Dec 2026 · the prize money is waiting for these entries",
      ),
    ).toBeTruthy();
    const links = screen.getAllByRole("link", { name: "Enter Winners" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      `/my/organizations/${ORG_ID}/tournaments/t-1#winners`,
      `/my/organizations/${ORG_ID}/tournaments/t-2#winners`,
    ]);
  });

  it("renders nothing when no winners are due", () => {
    const { container } = render(
      <WinnersDue organizationId={ORG_ID} tournaments={[]} />,
    );
    expect(container.innerHTML).toBe("");
  });
});
