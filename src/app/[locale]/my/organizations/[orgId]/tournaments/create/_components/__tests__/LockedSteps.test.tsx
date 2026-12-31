// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import BasicInfoStep from "../steps/BasicInfoStep";
import FormatStep from "../steps/FormatStep";
import FeesStep from "../steps/FeesStep";
import PrizesStep from "../steps/PrizesStep";
import {
  TournamentWizardProvider,
  useTournamentWizard,
} from "../TournamentWizardContext";
import type { PersistedState } from "../../types";
import type { EditStage } from "@/lib/tournaments/edit-policy";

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
    standardFee: 50,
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

function renderStep(
  step: React.ReactNode,
  editStage: EditStage,
  savedCapacity: number | null = null,
) {
  return render(
    <TournamentWizardProvider
      orgId={ORG_ID}
      initialData={INITIAL}
      editStage={editStage}
      savedCapacity={savedCapacity}
    >
      {step}
    </TournamentWizardProvider>,
  );
}

// `:disabled`, not the `.disabled` property: a control inside a disabled
// fieldset is disabled without carrying the attribute itself.
function isDisabled(el: Element) {
  return el.matches(":disabled");
}

function field(label: RegExp) {
  return { disabled: isDisabled(screen.getByLabelText(label)) };
}

function Hydrated({ children }: { children: React.ReactNode }) {
  return useTournamentWizard().isHydrated ? children : null;
}

/** Stands in for WizardShell's Next button, which runs the step's handler. */
function NextButton({ step = 1 }: { step?: number }) {
  const { triggerStepHandler } = useTournamentWizard();
  return (
    <button type="button" onClick={() => void triggerStepHandler(step)}>
      Next
    </button>
  );
}

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

describe("format step layout", () => {
  it("offers the time controls from slowest to fastest, and the format on its own", async () => {
    renderStep(<FormatStep />, "published");
    const options = (label: RegExp) =>
      within(screen.getByLabelText(label))
        .getAllByRole("option")
        .slice(1)
        .map((option) => option.textContent);
    await screen.findByText(/format & schedule/i);
    expect(options(/^time control/i)).toEqual(["Classical", "Rapid", "Blitz"]);
    expect(options(/^format/i)).toEqual(["Swiss", "Round Robin", "Knockout"]);
  });

  it("groups the schedule with the dates, and capacity with the restrictions", async () => {
    const { container } = renderStep(
      <Hydrated>
        <FormatStep />
      </Hydrated>,
      "published",
    );
    await screen.findByText(/format & schedule/i);
    const text = container.textContent ?? "";
    const order = [
      "Number of Rounds",
      "Base Time",
      "Schedules",
      "Registration Deadline",
      "Add Schedule Item",
      "Rating",
      "Restrictions",
      "Max Participants",
      "Age Cutoff",
      "Add Restriction",
    ].map((label) => text.indexOf(label));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe("wizard steps under the edit policy", () => {
  it("leaves every field editable on an unpaid listing", async () => {
    renderStep(<FormatStep />, "published");
    await screen.findByText(/format & schedule/i);
    expect(field(/start date/i).disabled).toBe(false);
    expect(field(/number of rounds/i).disabled).toBe(false);
    expect(
      isDisabled(screen.getByRole("button", { name: /add restriction/i })),
    ).toBe(false);
  });

  it("disables what a payment locked, and only that", async () => {
    renderStep(<FormatStep />, "paid", 64);
    await screen.findByText(/format & schedule/i);
    expect(field(/start date/i).disabled).toBe(true);
    expect(field(/end date/i).disabled).toBe(true);
    expect(field(/base time/i).disabled).toBe(true);
    expect(field(/^time control/i).disabled).toBe(true);
    expect(field(/^format/i).disabled).toBe(true);
    expect(field(/fide rated/i).disabled).toBe(true);
    expect(
      isDisabled(screen.getByRole("button", { name: /add restriction/i })),
    ).toBe(true);
    // Still the organizer's to move.
    expect(field(/registration deadline/i).disabled).toBe(false);
    expect(field(/number of rounds/i).disabled).toBe(false);
    // Increase-only rather than locked.
    expect(field(/max participants/i).disabled).toBe(false);
  });

  it("only lets capacity go up after a payment", async () => {
    renderStep(
      <>
        <FormatStep />
        <NextButton />
      </>,
      "paid",
      64,
    );
    await screen.findByText(/format & schedule/i);
    const input = screen.getByLabelText(/max participants/i);
    expect(input.getAttribute("min")).toBe("64");
    screen.getByText(/capacity can only go up from 64/i);

    fireEvent.change(input, { target: { value: "48" } });
    fireEvent.click(screen.getByRole("button", { name: /^next$/i }));
    await waitFor(() => screen.getByText(/can't go below 64/i));
  });

  it("only lets a published tournament's deadline move later", async () => {
    renderStep(
      <>
        <FormatStep />
        <NextButton />
      </>,
      "published",
    );
    await screen.findByText(/can only be moved later/i);
    const input = screen.getByLabelText(/registration deadline/i);
    expect(input.getAttribute("min")).toBe("2099-08-25T23:59");

    fireEvent.change(input, { target: { value: "2099-08-24T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/deadline can only move later/i);
    fireEvent.change(input, { target: { value: "2099-08-26T10:00" } });
    await waitFor(() =>
      expect(screen.queryByText(/deadline can only move later/i)).toBeNull(),
    );
  });

  it("lets prizes only grow after a payment", async () => {
    render(
      <TournamentWizardProvider
        orgId={ORG_ID}
        editStage="paid"
        initialData={{
          ...INITIAL,
          currentStepIndex: 3,
          prizesData: {
            categories: [
              {
                id: "category-1",
                name: "Open",
                prizes: [
                  {
                    id: "prize-1",
                    placement: 1,
                    amount: 300,
                    items: ["trophy"],
                    description: null,
                  },
                ],
              },
            ],
            specialPrizes: [],
          },
        }}
      >
        <Hydrated>
          <PrizesStep />
          <NextButton step={3} />
        </Hydrated>
      </TournamentWizardProvider>,
    );
    await screen.findByText(/prizes can only be added to/i);
    const box = (name: RegExp) => screen.getAllByRole("checkbox", { name });
    expect(isDisabled(screen.getByDisplayValue("Open"))).toBe(true);
    expect(isDisabled(box(/trophy/i)[0])).toBe(true);
    expect(isDisabled(box(/medal/i)[0])).toBe(false);
    expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();

    fireEvent.click(box(/other/i)[0]);
    fireEvent.change(screen.getByDisplayValue("300"), {
      target: { value: "200" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/can't be lower than before/i);
    screen.getByText(/describe the other item/i);

    fireEvent.click(screen.getByRole("button", { name: /\+ add prize$/i }));
    expect(
      screen.getAllByRole("button", { name: /remove prize row/i }),
    ).toHaveLength(1);
    expect(isDisabled(box(/trophy/i)[1])).toBe(false);
  });

  it("puts no floor on capacity before anyone has paid", async () => {
    renderStep(<FormatStep />, "published", 64);
    await screen.findByText(/format & schedule/i);
    expect(screen.getByLabelText(/max participants/i).getAttribute("min")).toBe(
      "2",
    );
    expect(screen.queryByText(/can only go up/i)).toBeNull();
  });

  it("locks an unset limit after a payment, since none can be added", async () => {
    renderStep(<FormatStep />, "paid", null);
    await screen.findByText(/format & schedule/i);
    expect(field(/max participants/i).disabled).toBe(true);
  });

  it("wants registration closed an hour before the first schedule item", async () => {
    render(
      <TournamentWizardProvider
        orgId={ORG_ID}
        initialData={{
          ...INITIAL,
          formatData: {
            ...INITIAL.formatData,
            registrationDeadline: "2099-09-01T08:01",
            schedule: [
              {
                id: "r1",
                title: "Round 1",
                date: "2099-09-01",
                startTime: "09:00",
                endTime: "13:00",
              },
            ],
          },
        }}
      >
        <Hydrated>
          <FormatStep />
          <NextButton />
        </Hydrated>
      </TournamentWizardProvider>,
    );
    await screen.findByText(/format & schedule/i);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/must close at least 1 hour before/i);
    fireEvent.change(screen.getByLabelText(/registration deadline/i), {
      target: { value: "2099-09-01T08:00" },
    });
    await waitFor(() =>
      expect(screen.queryByText(/must close at least 1 hour/i)).toBeNull(),
    );
  });

  it("accepts an empty maximum as no limit", async () => {
    renderStep(
      <>
        <FormatStep />
        <NextButton />
      </>,
      "published",
      64,
    );
    await screen.findByText(/format & schedule/i);
    const input = screen.getByLabelText(/max participants/i);
    screen.getByText(/leave empty for no limit/i);
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/at least 2 participants/i);
    fireEvent.change(input, { target: { value: "" } });
    await waitFor(() =>
      expect(screen.queryByText(/at least 2 participants/i)).toBeNull(),
    );
  });

  it("locks capacity once the tournament has started", async () => {
    renderStep(<FormatStep />, "ongoing", 64);
    await screen.findByText(/format & schedule/i);
    expect(field(/max participants/i).disabled).toBe(true);
    expect(screen.queryByText(/can only go up/i)).toBeNull();
  });

  it("locks the whole fees step after a payment", async () => {
    renderStep(<FeesStep />, "paid");
    await screen.findByText(/entry fees/i);
    const amounts = screen.getAllByRole("spinbutton");
    expect(amounts.length).toBeGreaterThan(0);
    for (const input of amounts) {
      expect(isDisabled(input)).toBe(true);
    }
  });

  it("keeps cosmetic venue details editable after a payment", async () => {
    renderStep(<BasicInfoStep />, "paid");
    await screen.findByText(/basic information/i);
    expect(field(/tournament name/i).disabled).toBe(false);
    expect(field(/^venue/i).disabled).toBe(false);
    expect(field(/^city/i).disabled).toBe(false);
    expect(field(/^country/i).disabled).toBe(true);
    expect(field(/^state/i).disabled).toBe(true);
  });

  it("locks everything once the tournament has started", async () => {
    renderStep(<BasicInfoStep />, "ongoing");
    await screen.findByText(/basic information/i);
    expect(field(/description/i).disabled).toBe(true);
    expect(field(/tournament name/i).disabled).toBe(true);
    expect(field(/^venue/i).disabled).toBe(true);
    expect(field(/^city/i).disabled).toBe(true);
  });
});
