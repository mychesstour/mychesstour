// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import FeesStep from "../steps/FeesStep";
import {
  TournamentWizardProvider,
  useTournamentWizard,
} from "../TournamentWizardContext";
import { NO_FEES } from "../entryFees";
import type { FeesData } from "../../types";
import type { CommissionTerms } from "@/lib/commission/terms";

const DATES = {
  startDate: "2099-09-10",
  registrationDeadline: "2099-09-09T12:00",
};

function Ready({
  children,
  fees,
}: {
  children: React.ReactNode;
  fees?: FeesData;
}) {
  const wizard = useTournamentWizard();
  const { isHydrated, formatData, setFormatData, setFeesData } = wizard;
  React.useEffect(() => {
    if (isHydrated && !formatData.startDate) {
      setFormatData((f) => ({ ...f, ...DATES }));
      if (fees) setFeesData(fees);
    }
  }, [isHydrated, formatData.startDate, setFormatData, setFeesData, fees]);
  return isHydrated && formatData.startDate ? children : null;
}

function renderFees(
  fees?: FeesData,
  commission: CommissionTerms | null = null,
) {
  render(
    <TournamentWizardProvider orgId="org-1" commission={commission}>
      <Ready fees={fees}>
        <FeesStep />
      </Ready>
    </TournamentWizardProvider>,
  );
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const toggle = (name: string) =>
  fireEvent.click(screen.getByRole("checkbox", { name }));
const add = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "+ Add Fee" }));
  fireEvent.click(screen.getByRole("button", { name }));
};
const table = (index = 0) =>
  within(screen.getAllByTestId("price-table")[index])
    .getAllByRole("row")
    .map((row) => Array.from(row.children, (cell) => cell.textContent));
const prices = () =>
  screen.getAllByTestId("price-table").map((_, index) =>
    table(index)
      .slice(1)
      .map((row) => row[1]),
  );
const EIGHT_MIN_TWO: CommissionTerms = {
  rate: 8,
  minCents: 200,
  fixed: false,
  next: null,
};
const SAME = "Use the same early-bird discount and late fee for every fee";

function setUp(commission: CommissionTerms | null = null) {
  renderFees(undefined, commission);
  type("Standard Fee", "100");
  toggle("Early-bird discount");
  type("Discount", "20");
  toggle("Late fee");
  fireEvent.change(document.getElementById("late-fee")!, {
    target: { value: "10" },
  });
  add("OKU");
  type("OKU fee", "50");
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("FeesStep", () => {
  it("applies the standard fee's early-bird discount and late fee to every fee", () => {
    setUp();
    expect(prices()).toEqual([
      ["RM 80.00", "RM 100.00", "RM 110.00"],
      ["RM 30.00", "RM 50.00", "RM 60.00"],
    ]);
    expect(screen.queryByLabelText("OKU late fee")).toBeNull();
  });

  it("lets each fee have its own once the checkbox is off, starting from the shared ones", () => {
    setUp();
    toggle(SAME);
    expect(screen.getByLabelText("OKU early-bird discount")).toHaveProperty(
      "value",
      "20",
    );
    type("OKU early-bird discount", "5");
    type("OKU late fee", "0");
    expect(prices()).toEqual([
      ["RM 80.00", "RM 100.00", "RM 110.00"],
      ["RM 45.00", "RM 50.00", "RM 50.00"],
    ]);

    toggle(SAME);
    expect(prices()[1]).toEqual(["RM 30.00", "RM 50.00", "RM 60.00"]);
  });

  it("shows the commission and the net amount of every price (#1218)", () => {
    setUp(EIGHT_MIN_TWO);
    expect(table(0)).toEqual([
      ["Price", "Player pays", "Commission (8%)", "You receive"],
      ["Early bird", "RM 80.00", "RM 6.40", "RM 73.60"],
      ["Normal", "RM 100.00", "RM 8.00", "RM 92.00"],
      ["Late", "RM 110.00", "RM 8.80", "RM 101.20"],
    ]);
    expect(table(1).slice(1)).toEqual([
      ["Early bird", "RM 30.00", "RM 2.40", "RM 27.60"],
      ["Normal", "RM 50.00", "RM 4.00", "RM 46.00"],
      ["Late", "RM 60.00", "RM 4.80", "RM 55.20"],
    ]);
    expect(screen.queryByTestId("net-breakdown")).toBeNull();

    toggle(SAME);
    type("OKU early-bird discount", "35");
    expect(table(1)[1]).toEqual([
      "Early bird",
      "RM 15.00",
      "RM 2.00",
      "RM 13.00",
    ]);
  });

  it("leaves out the commission when the rate couldn't be loaded", () => {
    setUp();
    expect(table(0)).toEqual([
      ["Price", "Player pays"],
      ["Early bird", "RM 80.00"],
      ["Normal", "RM 100.00"],
      ["Late", "RM 110.00"],
    ]);
  });

  it("keeps a free fee free", () => {
    setUp();
    type("OKU fee", "0");
    expect(prices()).toHaveLength(1);
    expect(
      screen.getByText(
        "A free fee stays free, with no early bird or late fee.",
      ),
    ).toBeDefined();
  });

  it("offers a kind of fee more than once, except OKU", () => {
    setUp();
    add("Age-Based");
    add("Age-Based");
    expect(screen.getByText("Age-Based 1")).toBeDefined();
    expect(screen.getByText("Age-Based 2")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "+ Add Fee" }));
    expect(screen.queryByRole("button", { name: "OKU" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Age-Based 1 fee" }),
    );
    expect(screen.queryByText("Age-Based 2")).toBeNull();
  });

  it("shows a late price that has started, and doesn't let its start change", () => {
    renderFees({
      ...NO_FEES,
      standardFee: 50,
      late: {
        fee: 20,
        hoursBefore: 288,
        startedAt: "2099-08-28T04:00:00.000Z",
      },
    });
    const start = screen.getByLabelText("Starts");
    expect(start).toHaveProperty("value", "2099-08-28T12:00");
    expect(start).toHaveProperty("disabled", true);
    expect(
      screen.getByText(
        "The late price has started. It stays on, even if you move the registration deadline.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/It moves with the deadline/)).toBeNull();
  });

  it("hides the checkbox until there is an early bird or a late fee", () => {
    renderFees();
    expect(screen.queryByRole("checkbox", { name: SAME })).toBeNull();
    toggle("Late fee");
    expect(screen.getByRole("checkbox", { name: SAME })).toHaveProperty(
      "checked",
      true,
    );
  });

  it("sets the date and time the early bird ends and the late fee starts", () => {
    renderFees();
    toggle("Early-bird discount");
    type("Ends", "2099-08-31T18:30");
    expect(screen.getByLabelText("Ends")).toHaveProperty(
      "value",
      "2099-08-31T18:30",
    );

    toggle("Late fee");
    const start = () => screen.getByLabelText("Starts") as HTMLInputElement;
    expect(start().value).toBe("2099-09-07T12:00");
    expect([start().min, start().max]).toEqual([
      "2099-09-06T12:00",
      "2099-09-08T12:00",
    ]);
    type("Starts", "2099-09-07T21:07");
    expect(start().value).toBe("2099-09-07T21:07");
    type("Starts", "");
    expect(start().value).toBe("");
    toggle("Late fee");
    toggle("Late fee");
    expect(start().value).toBe("2099-09-07T12:00");
  });
});
