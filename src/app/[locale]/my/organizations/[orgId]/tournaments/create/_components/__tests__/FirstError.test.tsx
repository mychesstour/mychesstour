// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import WizardShell from "../WizardShell";
import { TournamentWizardProvider } from "../TournamentWizardContext";
import { blankTier, NO_FEES } from "../entryFees";
import type { FormatData, PersistedState } from "../../types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const ORG_ID = "11111111-1111-4111-8111-111111111111";

const INITIAL: PersistedState = {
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
    schedule: Array.from({ length: 12 }, (_, i) => ({
      id: `row-${i}`,
      title: `Round ${i + 1}`,
      date: "2099-09-01",
      startTime: `${String(9 + i).padStart(2, "0")}:00`,
      endTime: `${10 + i}:00`,
    })),
  },
  feesData: { ...NO_FEES, standardFee: 50 },
  prizesData: { categories: [], specialPrizes: [] },
  tournamentId: null,
  currentStepIndex: 1,
  completedSteps: [0],
};

const scrolled = vi.fn();

function renderWizard(overrides: Partial<PersistedState>) {
  render(
    <TournamentWizardProvider
      orgId={ORG_ID}
      initialData={{ ...INITIAL, ...overrides }}
      commission={null}
    >
      <WizardShell orgId={ORG_ID} orgName="KL Chess" />
    </TournamentWizardProvider>,
  );
}

const renderFormat = (format: Partial<FormatData>) =>
  renderWizard({ formatData: { ...INITIAL.formatData, ...format } });

async function next() {
  const button = screen.getByRole("button", { name: /^Next/ });
  button.focus();
  await act(async () => {
    fireEvent.click(button);
  });
}

const focused = () => document.activeElement as HTMLElement;

function describedText(element: HTMLElement) {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");
}

beforeEach(() => {
  scrolled.mockReset();
  Element.prototype.scrollIntoView = function (options) {
    scrolled(this, options);
  };
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("the wizard shows the first error when Next is refused (#1213)", () => {
  it("moves to a deadline that is too late, every time", async () => {
    renderFormat({ registrationDeadline: "2099-09-01T08:30" });
    const deadline = screen.getByLabelText("Registration Deadline");

    await next();
    expect(focused()).toBe(deadline);
    expect(scrolled).toHaveBeenLastCalledWith(deadline, {
      block: "center",
      behavior: "instant",
    });
    expect(deadline.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(deadline)).toBe(
      "Registration must close at least 1 hour before the first schedule item.",
    );

    await next();
    expect(focused()).toBe(deadline);
    expect(scrolled).toHaveBeenCalledTimes(2);
  });

  it("picks the first of several errors on the page", async () => {
    renderFormat({
      rounds: "",
      registrationDeadline: "",
      schedule: [],
    });
    await next();
    expect(focused()).toBe(screen.getByLabelText("Number of Rounds"));
  });

  it("moves to the message when no field has the error", async () => {
    renderFormat({ schedule: [] });
    await next();
    expect(focused().textContent).toBe(
      "Add at least one item to the schedule.",
    );
  });

  it("moves to the time that is missing in a schedule item", async () => {
    renderFormat({
      schedule: [{ ...INITIAL.formatData.schedule[0], endTime: "" }],
    });
    await next();
    expect(focused()).toBe(screen.getByLabelText("Ends"));
  });

  it("moves to the start of a schedule item that overlaps", async () => {
    const [first, second] = INITIAL.formatData.schedule;
    renderFormat({ schedule: [first, { ...second, startTime: "09:30" }] });
    await next();
    expect(focused()).toBe(screen.getAllByLabelText("Starts")[1]);
  });

  it("moves to a restriction without a country", async () => {
    renderFormat({
      restrictions: [{ id: "r1", kind: "nationality", value: "" }],
    });
    await next();
    expect(focused().getAttribute("role")).toBe("combobox");
    expect(focused().getAttribute("aria-invalid")).toBe("true");
  });

  it("moves to a taken name in the first step", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ available: false })),
    );
    renderWizard({ currentStepIndex: 0, completedSteps: [] });
    await next();
    expect(focused().id).toBe("tournament-name");
    expect(describedText(focused())).toMatch(/already used this name/);
  });

  it("goes through the venue as name, city, state, country (#1248)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ available: true })),
    );
    renderWizard({
      currentStepIndex: 0,
      completedSteps: [],
      basicInfoData: {
        ...INITIAL.basicInfoData,
        venueCity: "",
        venueState: "",
      },
    });
    expect(
      [...document.querySelectorAll("[id^=venue-]")].map(({ id }) => id),
    ).toEqual(["venue-name", "venue-city", "venue-state", "venue-country"]);

    await next();
    expect(focused().id).toBe("venue-city");
  });

  it("moves to a fee's own error in the Fees step", async () => {
    renderWizard({
      currentStepIndex: 2,
      feesData: {
        ...NO_FEES,
        standardFee: 50,
        tiers: [
          {
            ...blankTier("rating_based"),
            amount: 20,
            ratingFrom: 1800,
            ratingTo: 1200,
          },
        ],
      },
    });
    await next();
    expect(focused().getAttribute("aria-label")).toBe("Rating from … to");
    expect(describedText(focused())).toBe("Must be ≥ rating from.");
  });

  it("moves to a prize without an amount in the Prizes step", async () => {
    renderWizard({
      currentStepIndex: 3,
      prizesData: {
        categories: [
          {
            id: "c1",
            name: "Open",
            prizes: [{ id: "p1", placement: 1, amount: "" }],
          },
        ],
        specialPrizes: [{ id: "s1", name: "", amount: "" }],
      },
    });
    await next();
    expect(focused().getAttribute("aria-describedby")).toBe("p1-amount-error");
  });

  it("leaves the focus alone when the step is complete", async () => {
    renderFormat({});
    await next();
    expect(screen.getByText("Entry Fees", { selector: "h2" })).toBeDefined();
    expect(scrolled).not.toHaveBeenCalled();
  });
});
