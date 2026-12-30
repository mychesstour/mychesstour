// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import FeesStep from "../steps/FeesStep";
import ReviewStep from "../steps/ReviewStep";
import {
  TournamentWizardProvider,
  useTournamentWizard,
} from "../TournamentWizardContext";
import type { FeesData, PersistedState } from "../../types";
import { blankTier } from "../entryFees";
import type { CommissionTerms } from "@/lib/commission/terms";

vi.stubGlobal("fetch", vi.fn());

const ORG_ID = "11111111-1111-4111-8111-111111111111";

const INITIAL = {
  basicInfoData: {
    name: "KL Open",
    description: "",
    venueName: "Dewan",
    venueCountry: "MY",
    venueState: "Selangor",
    venueCity: "1 Jalan",
  },
  formatData: {
    formatType: "Rapid",
    system: "Swiss",
    rounds: 7,
    baseTime: 15,
    increment: 0,
    delay: 0,
    startDate: "2099-09-01",
    endDate: "2099-09-02",
    registrationDeadline: "2099-08-25T23:59",
    maxParticipants: 64,
    fideRated: false,
    nationalRated: true,
    restrictions: [],
    ageCutoff: "january_1",
    schedule: [],
  },
  feesData: {
    standardFee: 22,
    tiers: [],
    earlyBird: null,
    late: null,
    sameOffsets: true,
    preservedFees: [],
  },
  prizesData: { categories: [], specialPrizes: [] },
  tournamentId: "t1",
  currentStepIndex: 0,
  completedSteps: [],
} satisfies PersistedState;

const NOW_EIGHT: CommissionTerms = {
  rate: 8,
  minCents: 0,
  fixed: false,
  next: null,
};

function Hydrated({ children }: { children: React.ReactNode }) {
  return useTournamentWizard().isHydrated ? children : null;
}

function renderStep(
  step: React.ReactNode,
  commission: CommissionTerms | null,
  standardFee: number = 22,
  fees: Partial<FeesData> = {},
) {
  return render(
    <TournamentWizardProvider
      orgId={ORG_ID}
      initialData={{
        ...INITIAL,
        feesData: { ...INITIAL.feesData, standardFee, ...fees },
      }}
      commission={commission}
    >
      <Hydrated>{step}</Hydrated>
    </TournamentWizardProvider>,
  );
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("FeesStep commission", () => {
  it("deducts the commission from the fee the player pays", () => {
    renderStep(<FeesStep />, NOW_EIGHT);
    const breakdown = within(screen.getByTestId("net-breakdown"));
    expect(breakdown.getByText("RM 22.00")).toBeTruthy();
    expect(breakdown.getByText("Commission (8%)")).toBeTruthy();
    expect(breakdown.getByText("RM 1.76")).toBeTruthy();
    expect(breakdown.getByText("You receive")).toBeTruthy();
    expect(breakdown.getByText("RM 20.24")).toBeTruthy();
  });

  it("rounds the commission down to the sen, as the database does", () => {
    renderStep(<FeesStep />, NOW_EIGHT, 25.01);
    const breakdown = within(screen.getByTestId("net-breakdown"));
    expect(breakdown.getByText("RM 2.00")).toBeTruthy();
    expect(breakdown.getByText("RM 23.01")).toBeTruthy();
  });

  it("says who bears the commission and that it is fixed at publish", () => {
    const { container } = renderStep(<FeesStep />, NOW_EIGHT);
    const text = container.textContent ?? "";
    expect(text).toContain(
      "MY Chess Tour deducts its platform commission of 8% from each entry fee. Players pay the fee you set, and you receive the rest. To keep your margin, raise your fee to cover it.",
    );
    expect(text).toContain("The rate is fixed when you publish.");
    expect(text).not.toMatch(/10%|charged to the player|added on top/);
  });

  it("names a scheduled change", () => {
    const { container } = renderStep(<FeesStep />, {
      rate: 8,
      minCents: 0,
      fixed: false,
      next: {
        rate: 10,
        minCents: 0,
        effectiveAt: "2027-03-01T00:00:00+08:00",
      },
    });
    expect(container.textContent).toContain(
      "8% now. 10% for tournaments published from 1 Mar 2027.",
    );
  });

  it("uses a published tournament's own rate", () => {
    const { container } = renderStep(<FeesStep />, {
      rate: 7.5,
      minCents: 0,
      fixed: true,
      next: null,
    });
    expect(screen.getByText("Commission (7.5%)")).toBeTruthy();
    expect(container.textContent).toContain(
      "This tournament's rate was fixed at 7.5% when it was published.",
    );
    expect(container.textContent).not.toContain("fixed when you publish");
  });

  it("leaves out the amounts when the rate couldn't be loaded", () => {
    const { container } = renderStep(<FeesStep />, null);
    expect(screen.queryByTestId("net-breakdown")).toBeNull();
    expect(container.textContent).toContain(
      "MY Chess Tour deducts its platform commission from each entry fee.",
    );
  });
});

describe("ReviewStep commission", () => {
  it("shows what the player pays and what the organizer receives", () => {
    const { container } = renderStep(<ReviewStep />, NOW_EIGHT);
    expect(screen.getByText("Player Pays")).toBeTruthy();
    expect(screen.getByText("You Receive")).toBeTruthy();
    expect(screen.getByText("RM 22.00")).toBeTruthy();
    expect(screen.getByText("RM 20.24")).toBeTruthy();
    expect(container.textContent).toContain(
      "MY Chess Tour deducts its platform commission of 8% from each entry fee. Players pay the fee you set.",
    );
    expect(container.textContent).not.toMatch(/10%|charged to the player/);
  });

  it("shows both amounts for the early-bird and late prices too (#1218)", () => {
    renderStep(<ReviewStep />, { ...NOW_EIGHT, minCents: 200 }, 100, {
      earlyBird: { discount: 20, until: "2099-08-01T00:00" },
      late: { fee: 10, hoursBefore: 48 },
      tiers: [{ ...blankTier("oku"), amount: 0 }],
    });
    const rows = within(screen.getByRole("table"))
      .getAllByRole("row")
      .map((row) => Array.from(row.children, (cell) => cell.textContent));
    expect(rows).toEqual([
      ["Tier", "Player Pays", "You Receive"],
      ["Standard"],
      ["Early bird", "RM 80.00", "RM 73.60"],
      ["Normal", "RM 100.00", "RM 92.00"],
      ["Late", "RM 110.00", "RM 101.20"],
      ["OKU", "Free", "RM 0.00"],
    ]);
  });
});
